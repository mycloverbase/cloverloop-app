import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { confirmBookingPayment } from "@/lib/events/server";
import { getRazorpayCheckoutConnection, hashCheckoutToken, isValidCheckoutToken } from "@/lib/razorpay/checkout";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Called after Razorpay Checkout succeeds. The buyer proves the booking is theirs with the checkout
 * token; the booking is confirmed only if Razorpay reports the payment captured.
 */
export async function POST(request: Request) {
  const environment = getRazorpayOAuthMode();
  const admin = createSupabaseAdminClient();
  if (!environment || !admin) return json({ error: "Unavailable." }, 503);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const { bookingId, checkoutToken, razorpayPaymentId } = body;
  if (
    typeof bookingId !== "string" || !/^[0-9a-f-]{36}$/i.test(bookingId) ||
    !isValidCheckoutToken(checkoutToken) ||
    typeof razorpayPaymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(razorpayPaymentId)
  ) {
    return json({ error: "Invalid request." }, 400);
  }
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `booking-confirm:${clientIp}`, maxRequests: 60 }]))) {
      return json({ error: "Too many attempts. Please try again later." }, 429);
    }
  } catch {
    return json({ error: "Unavailable." }, 503);
  }
  const { data: booking, error } = await admin
    .from("event_bookings")
    .select("id,creator_id,booking_reference,amount_paise,currency,razorpay_order_id,razorpay_account_id,booking_status,payment_status,refund_status")
    .eq("id", bookingId)
    .eq("environment", environment)
    .eq("checkout_token_hash", hashCheckoutToken(checkoutToken))
    .maybeSingle();
  if (error) return json({ error: "Unavailable." }, 503);
  if (!booking) return json({ error: "This booking could not be found." }, 404);
  if (booking.payment_status === "paid") {
    return json({
      status: booking.booking_status === "cancelled" && booking.refund_status === "required" ? "refund_required" : booking.booking_status,
      bookingReference: booking.booking_reference,
    });
  }
  const connection = await getRazorpayCheckoutConnection(booking.creator_id, environment);
  if (!connection) return json({ status: "pending", bookingReference: booking.booking_reference });
  try {
    const result = await confirmBookingPayment(admin, connection, environment, booking, razorpayPaymentId);
    if (result === "mismatch") return json({ error: "This payment doesn't match your booking." }, 400);
    return json({ status: result, bookingReference: booking.booking_reference });
  } catch {
    return json({ status: "pending", bookingReference: booking.booking_reference });
  }
}
