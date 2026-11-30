import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { processBookingNotifications } from "@/lib/events/notifications";
import { hashBookingAccessToken, isServiceSlotAvailable, syncCalendarChange } from "@/lib/events/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" } });
}

const policyErrors: Record<string, [string, number]> = {
  BKCUT: ["This booking can no longer be changed online: the cancellation window has closed. Contact the creator.", 409],
  BKNCN: ["This booking can't be changed.", 409],
  BKSLT: ["That time isn't available. Please pick another.", 409],
  BKLIM: ["This booking has been rescheduled too many times. Contact the creator.", 409],
};

/**
 * Customer self-service from the private link in their email: view, cancel (within the creator's
 * policy) or reschedule a one-to-one session. Refunds are issued by the creator.
 */
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  if (!admin) return json({ error: "Unavailable." }, 503);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const { reference, token, action } = body;
  if (
    typeof reference !== "string" || !/^BK-[A-F0-9]{8}$/i.test(reference) ||
    typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    (action !== "view" && action !== "cancel" && action !== "reschedule")
  ) {
    return json({ error: "This link is invalid." }, 400);
  }
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `booking-manage:${clientIp}`, maxRequests: 60 }]))) {
      return json({ error: "Too many attempts. Please try again later." }, 429);
    }
  } catch {
    return json({ error: "Unavailable." }, 503);
  }

  const lookup = async () => {
    const { data } = await admin.rpc("get_booking_for_customer", {
      p_reference: reference,
      p_access_token_hash: hashBookingAccessToken(token),
    });
    return data && typeof data === "object" ? data as Record<string, unknown> : null;
  };
  const booking = await lookup();
  if (!booking) return json({ error: "This booking could not be found. Check the link in your email." }, 404);
  const publicView = (row: Record<string, unknown>) => {
    // The service ID is public (it's in the service page URL) and is needed to pick a new slot.
    const view = { ...row };
    delete view.booking_id;
    return view;
  };
  if (action === "view") return json({ booking: publicView(booking) });

  const bookingId = String(booking.booking_id);
  if (action === "cancel") {
    const reason = typeof body.reason === "string" ? body.reason.slice(0, 500) : null;
    const { data, error } = await admin.rpc("cancel_event_booking", { p_booking_id: bookingId, p_actor: "customer", p_reason: reason });
    if (error) {
      const known = error.code ? policyErrors[error.code] : undefined;
      return known ? json({ error: known[0] }, known[1]) : json({ error: "Your booking couldn't be cancelled. Please try again." }, 500);
    }
    const result = data as Record<string, unknown>;
    await syncCalendarChange(admin, String(result.creator_id), typeof result.google_calendar_event_id === "string" ? result.google_calendar_event_id : null, { type: "cancel" });
    await processBookingNotifications(admin, 10).catch(() => undefined);
    const updated = await lookup();
    return json({ booking: updated ? publicView(updated) : null });
  }

  // Reschedule (one-to-one sessions only).
  const startsAt = body.startsAt;
  if (booking.booking_type !== "service" || typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt))) {
    return json({ error: "Only one-to-one sessions can be rescheduled online." }, 400);
  }
  try {
    if (!(await isServiceSlotAvailable(admin, String(booking.service_id), startsAt))) {
      return json({ error: policyErrors.BKSLT[0] }, 409);
    }
  } catch {
    return json({ error: "We can't check the creator's calendar right now. Please try again shortly." }, 503);
  }
  const { data, error } = await admin.rpc("reschedule_service_booking", {
    p_booking_id: bookingId,
    p_actor: "customer",
    p_new_starts_at: new Date(startsAt).toISOString(),
  });
  if (error) {
    const known = error.code ? policyErrors[error.code] : undefined;
    return known ? json({ error: known[0] }, known[1]) : json({ error: "Your booking couldn't be moved. Please try again." }, 500);
  }
  const result = data as Record<string, unknown>;
  await syncCalendarChange(admin, String(result.creator_id), typeof result.google_calendar_event_id === "string" ? result.google_calendar_event_id : null, {
    type: "move",
    startIso: String(result.starts_at),
    endIso: String(result.ends_at),
    timezone: String(booking.timezone),
  });
  await processBookingNotifications(admin, 10).catch(() => undefined);
  const updated = await lookup();
  return json({ booking: updated ? publicView(updated) : null });
}
