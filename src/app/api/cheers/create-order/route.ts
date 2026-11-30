import { NextResponse } from "next/server";
import {
  CHEER_MAX_MESSAGE,
  CHEER_MAX_PAISE,
  CHEER_MESSAGE_MAX,
  CHEER_MIN_MESSAGE,
  CHEER_MIN_PAISE,
  CHEER_NAME_MAX,
  cleanCheerText,
} from "@/lib/cheers/amount";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { createCreatorRazorpayOrder } from "@/lib/payments/creator-payments";
import {
  getRazorpayCheckoutConnection,
  hashCheckoutToken,
  isRazorpayCheckoutEnabled,
  isRazorpayPartnerWebhookFulfillmentEnabled,
  isValidCheckoutToken,
  normalizeCustomerEmail,
} from "@/lib/razorpay/checkout";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Starts a Send a Cheer payment. The amount is validated again here and in the database; the
 * Razorpay order is created on the creator's own connected account.
 */
export async function POST(request: Request) {
  const environment = getRazorpayOAuthMode();
  if (!environment || !isRazorpayCheckoutEnabled(environment) || !isRazorpayPartnerWebhookFulfillmentEnabled(environment)) {
    return json({ error: "Cheers aren't available right now." }, 503);
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return json({ error: "Cheers aren't available right now." }, 503);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request." }, 400);
  }

  const amountPaise = body.amountPaise;
  if (typeof amountPaise !== "number" || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return json({ error: "Enter a valid amount.", code: "amount_invalid" }, 400);
  }
  if (amountPaise < CHEER_MIN_PAISE) return json({ error: CHEER_MIN_MESSAGE, code: "amount_below_minimum" }, 400);
  if (amountPaise > CHEER_MAX_PAISE) return json({ error: CHEER_MAX_MESSAGE, code: "amount_above_maximum" }, 400);

  const isAnonymous = body.isAnonymous === true;
  const senderName = isAnonymous ? null : cleanCheerText(body.senderName, CHEER_NAME_MAX);
  const message = cleanCheerText(body.message, CHEER_MESSAGE_MAX, true);
  const rawEmail = typeof body.senderEmail === "string" ? body.senderEmail.trim() : "";
  const senderEmail = rawEmail ? normalizeCustomerEmail(rawEmail) : null;
  if (rawEmail && !senderEmail) return json({ error: "Enter a valid email address, or leave it empty.", code: "email_invalid" }, 400);
  if (typeof body.message === "string" && body.message.trim().length > CHEER_MESSAGE_MAX) {
    return json({ error: `Keep your message under ${CHEER_MESSAGE_MAX} characters.`, code: "message_too_long" }, 400);
  }
  const username = body.storefrontUsername;
  if (typeof username !== "string" || !/^[a-z0-9][a-z0-9_-]{0,78}[a-z0-9]$/i.test(username) || !isValidCheckoutToken(body.checkoutToken)) {
    return json({ error: "Invalid request." }, 400);
  }

  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `cheer-checkout:${clientIp}`, maxRequests: 20 }]))) {
      return json({ error: "Too many attempts. Please try again later." }, 429);
    }
  } catch {
    return json({ error: "Cheers aren't available right now." }, 503);
  }

  const { data, error } = await admin.rpc("create_cheer_checkout", {
    p_storefront_username: username,
    p_amount_paise: amountPaise,
    p_sender_name: senderName,
    p_sender_email: senderEmail,
    p_is_anonymous: isAnonymous,
    p_message: message,
    p_checkout_token_hash: hashCheckoutToken(body.checkoutToken as string),
    p_environment: environment,
  });
  if (error) {
    if (error.code === "CHMIN") return json({ error: CHEER_MIN_MESSAGE, code: "amount_below_minimum" }, 400);
    if (error.code === "CHMAX") return json({ error: CHEER_MAX_MESSAGE, code: "amount_above_maximum" }, 400);
    if (error.message.includes("cheers_not_available")) return json({ error: "This creator isn't accepting cheers right now." }, 404);
    if (error.message.includes("razorpay_connection_unavailable")) return json({ error: "This creator can't accept payments right now." }, 409);
    if (error.message.includes("cheer_already_paid")) return json({ error: "This cheer has already been paid. Thank you!" }, 409);
    if (error.message.includes("cheer_checkout_conflict")) return json({ error: "Please refresh the page and try again." }, 409);
    if (error.code === "22023") return json({ error: "Check your details and try again." }, 400);
    console.error("A gift checkout could not be started.", { code: error.code });
    return json({ error: "Your cheer couldn't be started. Please try again." }, 500);
  }
  const row = data as Record<string, unknown> | null;
  if (!row || typeof row.cheer_id !== "string" || typeof row.creator_id !== "string" || row.amount_paise !== amountPaise) {
    return json({ error: "Your cheer couldn't be started. Please try again." }, 500);
  }

  const connection = await getRazorpayCheckoutConnection(row.creator_id, environment);
  if (!connection) {
    await admin.rpc("attach_cheer_razorpay_order", { p_cheer_id: row.cheer_id, p_razorpay_order_id: null, p_failed: true });
    return json({ error: "This creator can't accept payments right now." }, 409);
  }

  let razorpayOrderId = typeof row.razorpay_order_id === "string" ? row.razorpay_order_id : null;
  if (!razorpayOrderId && row.should_create_provider_order === true) {
    try {
      razorpayOrderId = await createCreatorRazorpayOrder(connection, {
        amountPaise,
        currency: "INR",
        receipt: row.cheer_id,
        notes: { cloverloop_type: "cheer", cloverloop_cheer_id: row.cheer_id, cloverloop_creator_id: row.creator_id },
      });
    } catch {
      await admin.rpc("attach_cheer_razorpay_order", { p_cheer_id: row.cheer_id, p_razorpay_order_id: null, p_failed: true });
      return json({ error: "Razorpay is unavailable right now. Please try again shortly." }, 502);
    }
    const { error: attachError } = await admin.rpc("attach_cheer_razorpay_order", {
      p_cheer_id: row.cheer_id,
      p_razorpay_order_id: razorpayOrderId,
      p_failed: false,
    });
    if (attachError) return json({ error: "Your cheer couldn't be started. Please try again." }, 500);
  }
  if (!razorpayOrderId) return json({ error: "Your cheer is being prepared. Please try again in a moment." }, 409);

  return json({
    cheerId: row.cheer_id,
    razorpayOrderId,
    amountPaise,
    currency: "INR",
    publicKey: connection.publicToken,
    storefrontName: typeof row.storefront_name === "string" ? row.storefront_name : "",
  });
}
