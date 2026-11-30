import { RazorpayApiError } from "@/lib/razorpay/checkout";
import {
  fetchPayment,
  recordSubscriptionPayment,
  syncProSubscription,
  verifySubscriptionCheckoutSignature,
} from "@/lib/billing/razorpay-billing";
import { billingJson, getCurrentSubscriptionRecord, requireBillingRequest } from "@/lib/billing/server";

export const runtime = "nodejs";

/**
 * Called by the browser after Razorpay Checkout completes. The signature proves the payment
 * belongs to this subscription; the subscription's state is then fetched from Razorpay itself,
 * so Pro is only granted for a subscription Razorpay reports as active.
 */
export async function POST(request: Request) {
  const context = await requireBillingRequest("pro-verify", 30);
  if (context instanceof Response) return context;
  const { user, admin, config } = context;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    return billingJson({ error: "Invalid request." }, 400);
  }
  const { paymentId, subscriptionId, signature } = body;
  if (
    typeof paymentId !== "string" ||
    typeof subscriptionId !== "string" ||
    typeof signature !== "string" ||
    !verifySubscriptionCheckoutSignature(paymentId, subscriptionId, signature, config.keySecret)
  ) {
    return billingJson({ error: "The payment could not be verified." }, 400);
  }

  try {
    const current = await getCurrentSubscriptionRecord(admin, user.id, config.environment);
    if (!current || current.provider_subscription_id !== subscriptionId) {
      return billingJson({ error: "This subscription does not belong to your account." }, 403);
    }
    const result = await syncProSubscription(admin, config, subscriptionId);
    const payment = await fetchPayment(config, paymentId).catch(() => null);
    if (payment) await recordSubscriptionPayment(admin, config.environment, subscriptionId, payment);
    return billingJson({ status: result.status ?? "pending", plan: result.plan ?? null });
  } catch (error) {
    if (error instanceof RazorpayApiError) {
      return billingJson({ error: "Razorpay is confirming your payment. Refresh the page in a moment.", code: "pending" }, 502);
    }
    return billingJson({ error: "Your subscription status could not be updated. Refresh the page in a moment." }, 500);
  }
}
