import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getProBillingConfig, getProBillingWebhookSecrets } from "@/lib/billing/config";
import {
  fetchPayment,
  recordSubscriptionPayment,
  syncProSubscription,
} from "@/lib/billing/razorpay-billing";
import { verifyRazorpayWebhookSignature } from "@/lib/razorpay/checkout";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Webhooks from CloverLoop's own Razorpay account for Pro Creator subscriptions.
 * Events only trigger a re-sync: the subscription (and any payment) is fetched from Razorpay's API,
 * so out-of-order, replayed or duplicate deliveries can't move a subscription to a wrong state.
 * Non-2xx responses make Razorpay retry.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (rawBody.length > 1_000_000) return json({ error: "Payload too large." }, 413);
  const signature = request.headers.get("x-razorpay-signature");
  const match = getProBillingWebhookSecrets().find(({ secret }) =>
    verifyRazorpayWebhookSignature(rawBody, signature, secret));
  if (!match) return json({ error: "Invalid signature." }, 400);

  let event: Record<string, unknown> | null;
  try {
    event = record(JSON.parse(rawBody));
  } catch {
    event = null;
  }
  const eventType = typeof event?.event === "string" ? event.event : null;
  if (!event || !eventType) return json({ error: "Invalid event." }, 400);
  if (!eventType.startsWith("subscription.")) return json({ ignored: true });

  const payload = record(event.payload);
  const subscriptionId = record(record(payload?.subscription)?.entity)?.id;
  if (typeof subscriptionId !== "string" || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) {
    return json({ error: "Invalid subscription event." }, 400);
  }

  const config = getProBillingConfig(match.environment);
  const admin = createSupabaseAdminClient();
  if (!config || !admin) return json({ error: "Billing is not configured." }, 503);

  try {
    const result = await syncProSubscription(admin, config, subscriptionId);
    const paymentId = record(record(payload?.payment)?.entity)?.id;
    if (result.result === "synced" && typeof paymentId === "string" && /^pay_[A-Za-z0-9]+$/.test(paymentId)) {
      const payment = await fetchPayment(config, paymentId);
      if (payment) await recordSubscriptionPayment(admin, config.environment, subscriptionId, payment);
    }

    const eventId = request.headers.get("x-razorpay-event-id");
    if (eventId && /^[A-Za-z0-9_-]{1,100}$/.test(eventId)) {
      await admin.from("creator_payment_webhook_events").upsert({
        provider: "razorpay",
        event_id: `billing:${match.environment}:${eventId}`,
        event_type: eventType.slice(0, 80),
        payload_hash: createHash("sha256").update(rawBody).digest("hex"),
      }, { onConflict: "provider,event_id", ignoreDuplicates: true });
    }
    return json({ received: true, result: result.result });
  } catch {
    console.error("A Pro subscription webhook could not be processed.", { eventType });
    return json({ error: "Processing failed." }, 500);
  }
}
