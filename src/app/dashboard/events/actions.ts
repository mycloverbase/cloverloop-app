"use server";

import { revalidatePath } from "next/cache";
import { buildEventPayload, buildServicePayload, type EventFormInput, type ServiceFormInput } from "@/lib/events/forms";
import { processBookingNotifications } from "@/lib/events/notifications";
import { isServiceSlotAvailable, setupBookingMeeting, syncCalendarChange } from "@/lib/events/server";
import { decryptGoogleToken, revokeGoogleToken } from "@/lib/google/calendar";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type Result = { ok: true; message: string; id?: string } | { ok: false; message: string; field?: string };

async function context() {
  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  if (!supabase || !admin) return null;
  const { data: { user } } = await supabase.auth.getUser();
  return user ? { supabase, admin, user } : null;
}

function saveError(error: { code?: string; message: string }): Result {
  if (error.code === "PRORQ") return { ok: false, message: "Events are part of Pro Creator. Upgrade on the Billing page to publish events." };
  if (error.code === "EVBKD") return { ok: false, message: "People have already paid for this event, so its time, price and capacity (below current bookings) can't change. Cancel the event instead if needed." };
  if (error.message.includes("storefront_required")) return { ok: false, message: "Create your storefront first." };
  if (error.message.includes("invalid_event_cover")) return { ok: false, message: "Upload the cover image again." };
  if (error.message.includes("event_in_past")) return { ok: false, field: "startsAt", message: "The event must start in the future." };
  if (error.message.includes("availability_required")) return { ok: false, field: "availability", message: "Add at least one available time before publishing." };
  if (error.code === "23514" || error.code === "22023") return { ok: false, message: "Some details aren't valid. Check the form and try again." };
  console.error("An event could not be saved.", { code: error.code });
  return { ok: false, message: "Your changes couldn't be saved. Please try again." };
}

export async function saveEventAction(input: EventFormInput): Promise<Result> {
  const built = buildEventPayload(input);
  if (!built.ok) return { ok: false, field: built.field, message: built.message };
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const { data, error } = await ctx.supabase.rpc("save_my_event", { p_event: built.value });
  if (error) return saveError(error);
  revalidatePath("/dashboard/events", "layout");
  return { ok: true, id: String(data), message: input.publish ? "Your event is published." : "Saved as a draft." };
}

export async function saveServiceAction(input: ServiceFormInput, archive = false): Promise<Result> {
  const built = buildServicePayload(input);
  if (!built.ok) return { ok: false, field: built.field, message: built.message };
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const service = archive ? { ...built.value.service, status: "archived" } : built.value.service;
  const { data, error } = await ctx.supabase.rpc("save_my_service", {
    p_service: service,
    p_availability: built.value.availability,
  });
  if (error) return saveError(error);
  revalidatePath("/dashboard/events", "layout");
  return { ok: true, id: String(data), message: archive ? "The service is archived." : input.publish ? "Your service is published." : "Saved as a draft." };
}

export async function cancelEventAction(eventId: string, reason: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const { data, error } = await ctx.supabase.rpc("cancel_my_event", { p_event_id: eventId, p_reason: reason.slice(0, 500) });
  if (error) return { ok: false, message: "The event couldn't be cancelled. Please try again." };
  await processBookingNotifications(ctx.admin, 25).catch(() => undefined);
  revalidatePath("/dashboard/events", "layout");
  const count = Number(data) || 0;
  return { ok: true, message: count ? `Event cancelled. ${count} attendee${count === 1 ? " was" : "s were"} notified; issue refunds from your Razorpay dashboard.` : "Event cancelled." };
}

async function ownedBooking(ctx: NonNullable<Awaited<ReturnType<typeof context>>>, bookingId: string) {
  const { data } = await ctx.supabase.rpc("get_my_event_booking", { p_booking_id: bookingId });
  return data && typeof data === "object" ? data as Record<string, unknown> : null;
}

export async function cancelBookingAction(bookingId: string, reason: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const booking = await ownedBooking(ctx, bookingId);
  if (!booking) return { ok: false, message: "Booking not found." };
  const { data, error } = await ctx.admin.rpc("cancel_event_booking", { p_booking_id: bookingId, p_actor: "creator", p_reason: reason.slice(0, 500) });
  if (error) return { ok: false, message: error.code === "BKNCN" ? "Only confirmed bookings can be cancelled." : "The booking couldn't be cancelled." };
  const result = data as Record<string, unknown>;
  await syncCalendarChange(ctx.admin, ctx.user.id, typeof result.google_calendar_event_id === "string" ? result.google_calendar_event_id : null, { type: "cancel" });
  await processBookingNotifications(ctx.admin, 10).catch(() => undefined);
  revalidatePath(`/dashboard/events/bookings/${bookingId}`);
  return { ok: true, message: "Booking cancelled and the customer notified. If a refund is due, issue it in Razorpay, then mark it refunded here." };
}

export async function rescheduleBookingAction(bookingId: string, startsAt: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const booking = await ownedBooking(ctx, bookingId);
  if (!booking || booking.booking_type !== "service" || typeof booking.service_id !== "string") {
    return { ok: false, message: "Only one-to-one sessions can be rescheduled." };
  }
  try {
    if (!(await isServiceSlotAvailable(ctx.admin, booking.service_id, startsAt))) {
      return { ok: false, message: "That time isn't available. Pick another slot." };
    }
  } catch {
    return { ok: false, message: "Your calendar couldn't be checked. Please try again shortly." };
  }
  const { data, error } = await ctx.admin.rpc("reschedule_service_booking", {
    p_booking_id: bookingId,
    p_actor: "creator",
    p_new_starts_at: new Date(startsAt).toISOString(),
  });
  if (error) return { ok: false, message: error.code === "BKSLT" ? "That time isn't available. Pick another slot." : "The booking couldn't be moved." };
  const result = data as Record<string, unknown>;
  await syncCalendarChange(ctx.admin, ctx.user.id, typeof result.google_calendar_event_id === "string" ? result.google_calendar_event_id : null, {
    type: "move",
    startIso: String(result.starts_at),
    endIso: String(result.ends_at),
    timezone: String(booking.timezone),
  });
  await processBookingNotifications(ctx.admin, 10).catch(() => undefined);
  revalidatePath(`/dashboard/events/bookings/${bookingId}`);
  return { ok: true, message: "Booking moved. The customer has been emailed the new time." };
}

export async function markBookingRefundedAction(bookingId: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const { data, error } = await ctx.supabase.rpc("mark_my_booking_refunded", { p_booking_id: bookingId });
  if (error || data !== true) return { ok: false, message: "Only bookings with a refund due can be marked refunded." };
  revalidatePath(`/dashboard/events/bookings/${bookingId}`);
  return { ok: true, message: "Marked as refunded." };
}

export async function retryMeetingAction(bookingId: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  if (!(await ownedBooking(ctx, bookingId))) return { ok: false, message: "Booking not found." };
  const status = await setupBookingMeeting(ctx.admin, bookingId).catch(() => "failed");
  await processBookingNotifications(ctx.admin, 10).catch(() => undefined);
  revalidatePath(`/dashboard/events/bookings/${bookingId}`);
  return status === "ready"
    ? { ok: true, message: "The meeting link is ready and has been emailed to the customer." }
    : { ok: false, message: status === "pending" ? "Google is still creating the Meet link. Check again in a minute." : "The meeting link still couldn't be created. Reconnect Google Calendar or add a meeting link to the service." };
}

export async function disconnectGoogleCalendarAction(): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { ok: false, message: "Please sign in again." };
  const { data } = await ctx.admin
    .from("creator_google_calendar_connections")
    .select("refresh_token_encrypted")
    .eq("creator_id", ctx.user.id)
    .maybeSingle();
  if (data?.refresh_token_encrypted) {
    try {
      await revokeGoogleToken(decryptGoogleToken(data.refresh_token_encrypted, ctx.user.id, "refresh"));
    } catch {
      // The connection is removed even if Google can't be reached.
    }
  }
  await ctx.admin.from("creator_google_calendar_connections").delete().eq("creator_id", ctx.user.id);
  revalidatePath("/dashboard/events/calendar");
  return { ok: true, message: "Google Calendar disconnected. Existing calendar events stay in your calendar." };
}
