import "server-only";
import { createHash, createHmac } from "node:crypto";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/site";
import { verifyCreatorPayment } from "@/lib/payments/creator-payments";
import {
  isRazorpayCheckoutEnabled,
  isRazorpayPartnerWebhookFulfillmentEnabled,
  type RazorpayCheckoutConnection,
} from "@/lib/razorpay/checkout";
import { slotsForDate, type AvailabilityRule, type BusyInterval, type SlotInputs } from "@/lib/events/slots";
import { addDays, localDateInZone } from "@/lib/events/time";
import {
  cancelGoogleEvent,
  createGoogleBookingEvent,
  getGoogleCalendarAccess,
  getGoogleEvent,
  GoogleCalendarError,
  queryGoogleBusy,
  updateGoogleEventTime,
} from "@/lib/google/calendar";
import { processBookingNotifications } from "@/lib/events/notifications";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
type Row = Record<string, unknown>;

const isRecord = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

function bookingLinkSecret(): string | null {
  const secret = process.env.BOOKING_LINK_SECRET?.trim();
  return secret && Buffer.byteLength(secret) >= 32 ? secret : null;
}

export function isEventBookingConfigured(environment: "test" | "live" | null): boolean {
  return Boolean(
    environment &&
    isRazorpayCheckoutEnabled(environment) &&
    isRazorpayPartnerWebhookFulfillmentEnabled(environment) &&
    bookingLinkSecret(),
  );
}

/** The customer's private manage-booking token, derived from the booking's checkout token hash. */
export function bookingAccessToken(checkoutTokenHash: string): string | null {
  const secret = bookingLinkSecret();
  return secret ? createHmac("sha256", secret).update(`booking-access:${checkoutTokenHash}`).digest("base64url") : null;
}

export function hashBookingAccessToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function bookingManageUrl(reference: string, token: string): string {
  const url = new URL("/bookings/manage", SITE_URL);
  url.hash = new URLSearchParams({ ref: reference, token }).toString();
  return url.toString();
}

// ---------------------------------------------------------------------------
// Availability.
// ---------------------------------------------------------------------------

export type ServiceAvailability = {
  creatorId: string;
  timezone: string;
  inputs: SlotInputs;
  calendarChecked: boolean;
};

export class AvailabilityError extends Error {
  constructor(readonly code: "not_found" | "calendar_unavailable") {
    super(code);
  }
}

/**
 * Rules and busy time for a service over [from, to): CloverLoop bookings and events, plus the
 * creator's Google Calendar when connected. If Google can't be reached, no slots are offered.
 */
export async function loadServiceAvailability(
  admin: AdminClient,
  serviceId: string,
  fromIso: string,
  toIso: string,
): Promise<ServiceAvailability> {
  const { data, error } = await admin.rpc("get_service_availability_inputs", {
    p_service_id: serviceId,
    p_from: fromIso,
    p_to: toIso,
  });
  if (error) throw new Error("availability_lookup_failed");
  if (!isRecord(data) || !isRecord(data.service)) throw new AvailabilityError("not_found");
  const service = data.service;
  if (service.status !== "published" || service.creator_is_pro !== true) throw new AvailabilityError("not_found");
  const creatorId = String(service.creator_id);
  const rules: AvailabilityRule[] = (Array.isArray(data.rules) ? data.rules : []).filter(isRecord).map((rule) => ({
    weekday: Number(rule.weekday),
    startMinute: Number(rule.start_minute),
    endMinute: Number(rule.end_minute),
  }));
  const busy: BusyInterval[] = (Array.isArray(data.busy) ? data.busy : []).filter(isRecord)
    .map((interval) => ({ start: String(interval.start), end: String(interval.end) }));

  let calendarChecked = false;
  try {
    const access = await getGoogleCalendarAccess(admin, creatorId);
    if (access) {
      busy.push(...await queryGoogleBusy(access, fromIso, toIso));
      calendarChecked = true;
    }
  } catch (calendarError) {
    // A connected calendar that can't answer must not be treated as free.
    if (calendarError instanceof GoogleCalendarError && calendarError.code === "revoked") {
      calendarChecked = false;
    } else {
      throw new AvailabilityError("calendar_unavailable");
    }
  }

  return {
    creatorId,
    timezone: String(service.timezone),
    calendarChecked,
    inputs: {
      rules,
      durationMinutes: Number(service.duration_minutes),
      bufferMinutes: Number(service.buffer_minutes),
      timezone: String(service.timezone),
      minNoticeMinutes: Number(service.min_notice_minutes),
      maxAdvanceDays: Number(service.max_advance_days),
      busy,
    },
  };
}

/** Bookable slots for one date in the service's time zone. */
export async function getServiceSlots(admin: AdminClient, serviceId: string, date: string) {
  // Look a day either side so time-zone edges and buffers are covered.
  const from = new Date(`${addDays(date, -1)}T00:00:00Z`).toISOString();
  const to = new Date(`${addDays(date, 2)}T00:00:00Z`).toISOString();
  const availability = await loadServiceAvailability(admin, serviceId, from, to);
  return {
    timezone: availability.timezone,
    calendarChecked: availability.calendarChecked,
    slots: slotsForDate(availability.inputs, date),
  };
}

/** Re-checks one start time against current availability (including Google) just before booking. */
export async function isServiceSlotAvailable(admin: AdminClient, serviceId: string, startsAt: string): Promise<boolean> {
  const start = new Date(startsAt);
  if (!Number.isFinite(start.getTime())) return false;
  const from = new Date(start.getTime() - 2 * 86_400_000).toISOString();
  const to = new Date(start.getTime() + 2 * 86_400_000).toISOString();
  const availability = await loadServiceAvailability(admin, serviceId, from, to);
  const date = localDateInZone(start, availability.timezone);
  return slotsForDate(availability.inputs, date).includes(start.toISOString());
}

// ---------------------------------------------------------------------------
// Payment confirmation.
// ---------------------------------------------------------------------------

export type BookingRecord = {
  id: string;
  amount_paise: number;
  currency: string;
  razorpay_order_id: string | null;
  razorpay_account_id: string;
};

export type BookingPaymentResult = "confirmed" | "refund_required" | "pending" | "mismatch";

export async function confirmBookingPayment(
  admin: AdminClient,
  connection: RazorpayCheckoutConnection,
  environment: "test" | "live",
  booking: BookingRecord,
  paymentId: string,
): Promise<BookingPaymentResult> {
  if (!booking.razorpay_order_id) return "pending";
  const check = await verifyCreatorPayment(connection, {
    razorpayOrderId: booking.razorpay_order_id,
    paymentId,
    amountPaise: booking.amount_paise,
    currency: booking.currency,
    receipt: booking.id,
    accountId: booking.razorpay_account_id,
  });
  if (check !== "captured") return check;
  const { data, error } = await admin.rpc("record_booking_payment", {
    p_booking_id: booking.id,
    p_environment: environment,
    p_razorpay_order_id: booking.razorpay_order_id,
    p_payment_id: paymentId,
    p_amount_paise: booking.amount_paise,
    p_currency: booking.currency,
  });
  if (error) {
    console.error("A booking payment could not be recorded.", { code: error.code });
    if (error.code === "22023" || error.code === "P0002") return "mismatch";
    throw new Error("booking_record_failed");
  }
  const result = isRecord(data) ? data : {};
  if (result.meeting_setup_status === "pending") {
    await setupBookingMeeting(admin, booking.id).catch(() => undefined);
  }
  await processBookingNotifications(admin, 10).catch(() => undefined);
  return result.result === "refund_required" ? "refund_required" : "confirmed";
}

export async function processBookingWebhookPayment(
  admin: AdminClient,
  connection: RazorpayCheckoutConnection,
  claim: { creator_id: string; environment: "test" | "live"; razorpay_order_id: string; razorpay_payment_id: string },
): Promise<"processed" | "ignored" | "failed" | "not_found"> {
  const { data, error } = await admin.rpc("find_booking_by_razorpay_order", {
    p_creator_id: claim.creator_id,
    p_environment: claim.environment,
    p_razorpay_order_id: claim.razorpay_order_id,
  });
  if (error) return "failed";
  if (!isRecord(data) || typeof data.booking_id !== "string") return "not_found";
  const result = await confirmBookingPayment(admin, connection, claim.environment, {
    id: data.booking_id,
    amount_paise: Number(data.amount_paise),
    currency: String(data.currency),
    razorpay_order_id: claim.razorpay_order_id,
    razorpay_account_id: String(data.razorpay_account_id),
  }, claim.razorpay_payment_id);
  return result === "confirmed" || result === "refund_required" ? "processed" : result === "mismatch" ? "ignored" : "failed";
}

// ---------------------------------------------------------------------------
// Google Calendar events and Meet links for one-to-one sessions.
// ---------------------------------------------------------------------------

type SessionRow = {
  id: string;
  creator_id: string;
  booking_reference: string;
  booking_status: string;
  customer_name: string;
  customer_email: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  google_calendar_event_id: string | null;
  meeting_setup_status: string;
  meeting_setup_attempts: number;
  service: { name: string; format: string; location: string | null; online_location: string | null } | null;
};

async function loadSession(admin: AdminClient, bookingId: string): Promise<SessionRow | null> {
  const { data } = await admin
    .from("event_bookings")
    .select("id,creator_id,booking_reference,booking_status,customer_name,customer_email,starts_at,ends_at,timezone,google_calendar_event_id,meeting_setup_status,meeting_setup_attempts,service:creator_services(name,format,location,online_location)")
    .eq("id", bookingId)
    .eq("booking_type", "service")
    .maybeSingle();
  return (data as unknown as SessionRow | null) ?? null;
}

/**
 * Creates the creator's calendar event (with a Google Meet link for online sessions). The Meet
 * link is only stored once Google reports the conference as created. Without Google Calendar, an
 * online session uses the service's own meeting link, or is flagged for the creator to fix.
 */
export async function setupBookingMeeting(admin: AdminClient, bookingId: string): Promise<string> {
  const session = await loadSession(admin, bookingId);
  if (!session || session.booking_status !== "confirmed" || !session.service) return "skipped";
  const online = session.service.format === "online";
  const setMeeting = (status: string, eventId: string | null, meetUrl: string | null, errorText: string | null) =>
    admin.rpc("set_booking_meeting", {
      p_booking_id: bookingId,
      p_status: status,
      p_google_event_id: eventId,
      p_meet_url: meetUrl,
      p_error: errorText,
    });

  let access;
  try {
    access = await getGoogleCalendarAccess(admin, session.creator_id);
  } catch {
    access = null;
  }

  if (!access) {
    if (!online) return "not_required";
    if (session.service.online_location) {
      await setMeeting("ready", null, null, null);
      return "ready";
    }
    await setMeeting("failed", null, null, "No Google Calendar connected and no meeting link on the service.");
    return "failed";
  }

  try {
    if (session.google_calendar_event_id) {
      // A previous attempt created the event; check whether Meet has finished.
      if (!online) return "not_required";
      const meeting = await getGoogleEvent(access, session.google_calendar_event_id);
      if (meeting.meetUrl) {
        await setMeeting("ready", session.google_calendar_event_id, meeting.meetUrl, null);
        return "ready";
      }
      if (meeting.pending) return "pending";
      await setMeeting("failed", session.google_calendar_event_id, null, "Google Meet could not be created for this event.");
      return "failed";
    }
    const created = await createGoogleBookingEvent(access, {
      requestId: `${session.id}-${session.meeting_setup_attempts}`,
      summary: `${session.service.name} with ${session.customer_name}`,
      description: `Booked on CloverLoop. Reference ${session.booking_reference}.`,
      startIso: session.starts_at,
      endIso: session.ends_at,
      timezone: session.timezone,
      attendeeEmail: session.customer_email,
      location: online ? null : session.service.location,
      withMeet: online,
    });
    if (!online) {
      await admin.from("event_bookings").update({ google_calendar_event_id: created.eventId }).eq("id", bookingId);
      return "not_required";
    }
    if (created.meetUrl) {
      await setMeeting("ready", created.eventId, created.meetUrl, null);
      return "ready";
    }
    await admin.from("event_bookings").update({ google_calendar_event_id: created.eventId }).eq("id", bookingId);
    if (created.pending) {
      // Meet usually finishes within a second or two; check once more before leaving it to retries.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const meeting = await getGoogleEvent(access, created.eventId);
      if (meeting.meetUrl) {
        await setMeeting("ready", created.eventId, meeting.meetUrl, null);
        return "ready";
      }
      if (meeting.pending) return "pending";
    }
    await setMeeting("failed", created.eventId, null, "Google Meet could not be created for this event.");
    return "failed";
  } catch (calendarError) {
    const code = calendarError instanceof GoogleCalendarError ? calendarError.code : "unexpected";
    if (online) await setMeeting("failed", null, null, `Google Calendar error: ${code}.`);
    return "failed";
  }
}

/** Mirrors a reschedule or cancellation in the creator's Google Calendar (best effort). */
export async function syncCalendarChange(
  admin: AdminClient,
  creatorId: string,
  googleEventId: string | null,
  change: { type: "cancel" } | { type: "move"; startIso: string; endIso: string; timezone: string },
): Promise<boolean> {
  if (!googleEventId) return true;
  try {
    const access = await getGoogleCalendarAccess(admin, creatorId);
    if (!access) return false;
    if (change.type === "cancel") await cancelGoogleEvent(access, googleEventId);
    else await updateGoogleEventTime(access, googleEventId, change.startIso, change.endIso, change.timezone);
    return true;
  } catch {
    console.error("A booking change could not be mirrored in Google Calendar.");
    return false;
  }
}

/** Retries meeting setup for confirmed online sessions that are still pending or failed. */
export async function retryPendingMeetings(admin: AdminClient, limit = 20) {
  const { data } = await admin
    .from("event_bookings")
    .select("id")
    .eq("booking_type", "service")
    .eq("booking_status", "confirmed")
    .in("meeting_setup_status", ["pending", "failed"])
    .lt("meeting_setup_attempts", 5)
    .gt("starts_at", new Date().toISOString())
    .limit(limit);
  let ready = 0;
  for (const row of data ?? []) {
    if ((await setupBookingMeeting(admin, String(row.id)).catch(() => "failed")) === "ready") ready += 1;
  }
  return { checked: data?.length ?? 0, ready };
}
