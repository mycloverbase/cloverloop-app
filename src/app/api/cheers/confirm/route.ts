import { NextResponse } from "next/server";
import { confirmCheerPayment } from "@/lib/cheers/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { getRazorpayCheckoutConnection, hashCheckoutToken, isValidCheckoutToken } from "@/lib/razorpay/checkout";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Called after Razorpay Checkout reports success. The visitor proves they started this cheer with
 * its checkout token; the payment is then fetched from Razorpay and only recorded if captured.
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
  const { cheerId, checkoutToken, razorpayPaymentId } = body;
  if (
    typeof cheerId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(cheerId) ||
    !isValidCheckoutToken(checkoutToken) ||
    typeof razorpayPaymentId !== "string" ||
    !/^pay_[A-Za-z0-9]+$/.test(razorpayPaymentId)
  ) {
    return json({ error: "Invalid request." }, 400);
  }
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `cheer-confirm:${clientIp}`, maxRequests: 60 }]))) {
      return json({ error: "Too many attempts. Please try again later." }, 429);
    }
  } catch {
    return json({ error: "Unavailable." }, 503);
  }

  const { data: cheer, error } = await admin
    .from("creator_cheers")
    .select("id,creator_id,amount_paise,currency,razorpay_order_id,razorpay_account_id,payment_status")
    .eq("id", cheerId)
    .eq("environment", environment)
    .eq("checkout_token_hash", hashCheckoutToken(checkoutToken))
    .maybeSingle();
  if (error) return json({ error: "Unavailable." }, 503);
  if (!cheer) return json({ error: "This cheer could not be found." }, 404);
  if (cheer.payment_status === "paid") return json({ status: "paid" });

  const connection = await getRazorpayCheckoutConnection(cheer.creator_id, environment);
  if (!connection) return json({ status: "pending" });
  try {
    const result = await confirmCheerPayment(admin, connection, environment, cheer, razorpayPaymentId);
    if (result === "mismatch") return json({ error: "This payment doesn't match your cheer." }, 400);
    return json({ status: result });
  } catch {
    return json({ status: "pending" });
  }
}
