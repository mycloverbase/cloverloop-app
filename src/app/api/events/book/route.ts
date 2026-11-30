import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { createCreatorRazorpayOrder } from "@/lib/payments/creator-payments";
import {
  AvailabilityError,
  bookingAccessToken,
  hashBookingAccessToken,
  isEventBookingConfigured,
  isServiceSlotAvailable,
} from "@/lib/events/server";
import {
  getRazorpayCheckoutConnection,
  hashCheckoutToken,
  isValidCheckoutToken,
  normalizeCustomerEmail,
} from "@/lib/razorpay/checkout";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

const errors: Record<string, [string, number, string?]> = {
  BKFUL: ["This event is sold out.", 409, "sold_out"],
  BKCLS: ["Registration for this event has closed.", 409, "registration_closed"],
  BKDUP: ["You've already booked this event with that email address.", 409, "already_booked"],
  BKSLT: ["That time was just taken or is no longer available. Please pick another.", 409, "slot_unavailable"],
  BKEXP: ["Your reservation expired. Please start again.", 409, "hold_expired"],
};

/**
 * Starts a paid booking: holds a seat (ticketed events) or a time slot (one-to-one) for 15
 * minutes and creates a Razorpay order on the creator's account. The price comes from the
 * database; the booking is only confirmed after the payment is verified.
 */
export async function POST(request: Request) {
  const environment = getRazorpayOAuthMode();
  const admin = createSupabaseAdminClient();
  if (!environment || !admin || !isEventBookingConfigured(environment)) {
    return json({ error: "Bookings aren't available right now." }, 503);
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const { kind, id, startsAt, checkoutToken } = body;
  const name = typeof body.customerName === "string" ? body.customerName.replace(/\s+/g, " ").trim() : "";
  const email = typeof body.customerEmail === "string" ? normalizeCustomerEmail(body.customerEmail) : null;
  if (
    (kind !== "event" && kind !== "service") ||
    typeof id !== "string" || !uuid.test(id) ||
    !isValidCheckoutToken(checkoutToken) ||
    name.length < 1 || name.length > 120
  ) {
    return json({ error: "Please check your details and try again." }, 400);
  }
  if (!email) return json({ error: "Enter a valid email address. Your confirmation is sent there.", code: "email_invalid" }, 400);
  if (kind === "service" && (typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt)))) {
    return json({ error: "Pick a time for your session." }, 400);
  }

  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `event-booking:${clientIp}`, maxRequests: 20 }]))) {
      return json({ error: "Too many attempts. Please try again later." }, 429);
    }
  } catch {
    return json({ error: "Bookings aren't available right now." }, 503);
  }

  const checkoutTokenHash = hashCheckoutToken(checkoutToken as string);
  const accessToken = bookingAccessToken(checkoutTokenHash);
  if (!accessToken) return json({ error: "Bookings aren't available right now." }, 503);

  if (kind === "service") {
    // Revalidate against current bookings and the creator's Google Calendar right before holding.
    try {
      if (!(await isServiceSlotAvailable(admin, id, startsAt as string))) {
        return json({ error: errors.BKSLT[0], code: "slot_unavailable" }, 409);
      }
    } catch (error) {
      if (error instanceof AvailabilityError && error.code === "not_found") return json({ error: "This service isn't available." }, 404);
      return json({ error: "We can't check the creator's calendar right now. Please try again shortly.", code: "calendar_unavailable" }, 503);
    }
  }

  const { data, error } = kind === "event"
    ? await admin.rpc("hold_event_ticket", {
        p_event_id: id,
        p_customer_name: name,
        p_customer_email: email,
        p_checkout_token_hash: checkoutTokenHash,
        p_access_token_hash: hashBookingAccessToken(accessToken),
        p_environment: environment,
      })
    : await admin.rpc("hold_service_slot", {
        p_service_id: id,
        p_starts_at: new Date(startsAt as string).toISOString(),
        p_customer_name: name,
        p_customer_email: email,
        p_checkout_token_hash: checkoutTokenHash,
        p_access_token_hash: hashBookingAccessToken(accessToken),
        p_environment: environment,
      });
  if (error) {
    const known = error.code ? errors[error.code] : undefined;
    if (known) return json({ error: known[0], code: known[2] }, known[1]);
    if (error.message.includes("not_available")) return json({ error: "This isn't available for booking right now." }, 404);
    if (error.message.includes("razorpay_connection_unavailable")) return json({ error: "This creator can't accept payments right now." }, 409);
    if (error.message.includes("booking_already_paid")) return json({ error: "This booking has already been paid." }, 409);
    if (error.code === "22023") return json({ error: "Please check your details and try again." }, 400);
    console.error("A booking hold could not be created.", { code: error.code });
    return json({ error: "Your booking couldn't be started. Please try again." }, 500);
  }
  const hold = data as Record<string, unknown> | null;
  if (!hold || typeof hold.booking_id !== "string" || typeof hold.creator_id !== "string" || typeof hold.amount_paise !== "number") {
    return json({ error: "Your booking couldn't be started. Please try again." }, 500);
  }

  const connection = await getRazorpayCheckoutConnection(hold.creator_id, environment);
  if (!connection) {
    await admin.rpc("attach_booking_razorpay_order", { p_booking_id: hold.booking_id, p_razorpay_order_id: null, p_failed: true });
    return json({ error: "This creator can't accept payments right now." }, 409);
  }
  let razorpayOrderId = typeof hold.razorpay_order_id === "string" ? hold.razorpay_order_id : null;
  if (!razorpayOrderId && hold.should_create_provider_order === true) {
    try {
      razorpayOrderId = await createCreatorRazorpayOrder(connection, {
        amountPaise: hold.amount_paise,
        currency: "INR",
        receipt: hold.booking_id,
        notes: {
          cloverloop_type: kind === "event" ? "event_ticket" : "session_booking",
          cloverloop_booking_id: hold.booking_id,
          cloverloop_booking_reference: String(hold.booking_reference ?? ""),
        },
      });
    } catch {
      await admin.rpc("attach_booking_razorpay_order", { p_booking_id: hold.booking_id, p_razorpay_order_id: null, p_failed: true });
      return json({ error: "Razorpay is unavailable right now. Please try again shortly." }, 502);
    }
    const { error: attachError } = await admin.rpc("attach_booking_razorpay_order", {
      p_booking_id: hold.booking_id,
      p_razorpay_order_id: razorpayOrderId,
      p_failed: false,
    });
    if (attachError) return json({ error: "Your booking couldn't be started. Please try again." }, 500);
  }
  if (!razorpayOrderId) return json({ error: "Your booking is being prepared. Please try again in a moment." }, 409);

  return json({
    bookingId: hold.booking_id,
    bookingReference: hold.booking_reference,
    razorpayOrderId,
    amountPaise: hold.amount_paise,
    currency: "INR",
    publicKey: connection.publicToken,
    title: hold.title,
    storefrontName: hold.storefront_name,
    holdExpiresAt: hold.hold_expires_at,
  });
}
