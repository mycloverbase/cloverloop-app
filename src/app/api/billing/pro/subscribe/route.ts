import { RazorpayApiError } from "@/lib/razorpay/checkout";
import {
  applySubscription,
  cancelProSubscription,
  createProSubscription,
  fetchProPlan,
  fetchProSubscription,
  type ProPlan,
  type RazorpaySubscription,
} from "@/lib/billing/razorpay-billing";
import { billingJson, requireBillingRequest } from "@/lib/billing/server";
import type { ProBillingConfig } from "@/lib/billing/config";

export const runtime = "nodejs";

function checkoutResponse(
  config: ProBillingConfig,
  plan: ProPlan,
  subscription: RazorpaySubscription,
  email: string | undefined,
) {
  return billingJson({
    subscriptionId: subscription.id,
    keyId: config.keyId,
    amountPaise: plan.amountPaise,
    currency: plan.currency,
    planName: plan.name,
    environment: config.environment,
    prefill: { email: email ?? "" },
  });
}

/**
 * Starts (or resumes) a Pro Creator subscription checkout. The plan and amount come from
 * CloverLoop's Razorpay plan; nothing about price is accepted from the browser.
 */
export async function POST() {
  const context = await requireBillingRequest("pro-subscribe", 10);
  if (context instanceof Response) return context;
  const { user, admin, config } = context;

  const plan = await fetchProPlan(config);
  if (!plan) return billingJson({ error: "Pro Creator billing is temporarily unavailable." }, 503);

  const { data: decision, error: beginError } = await admin.rpc("begin_creator_pro_subscription", {
    p_creator_id: user.id,
    p_environment: config.environment,
    p_plan_id: config.planId,
  });
  if (beginError || !decision || typeof decision !== "object") {
    console.error("A Pro subscription checkout could not be started.", { code: beginError?.code });
    return billingJson({ error: "Your subscription could not be started. Please try again." }, 500);
  }
  const { action, provider_subscription_id: existingId, stale_provider_subscription_id: staleId } =
    decision as Record<string, unknown>;

  try {
    if (action === "already_subscribed") {
      return billingJson({ error: "You already have a Pro Creator subscription.", code: "already_subscribed" }, 409);
    }

    if (action === "reuse" && typeof existingId === "string") {
      const existing = await fetchProSubscription(config, existingId);
      await applySubscription(admin, config, existing);
      if (existing.status === "created") return checkoutResponse(config, plan, existing, user.email);
      return billingJson({
        error: existing.status === "active" || existing.status === "authenticated"
          ? "Your Pro Creator subscription is being activated. Refresh the page in a moment."
          : "Your previous checkout has ended. Please try again.",
        code: "subscription_in_progress",
      }, 409);
    }

    if (action !== "create") {
      return billingJson({ error: "Your subscription could not be started. Please try again." }, 500);
    }
    if (typeof staleId === "string") {
      // An abandoned checkout: make sure it can no longer be paid.
      await cancelProSubscription(config, staleId, false).catch(() => undefined);
    }

    const created = await createProSubscription(config, user.id);
    const { error: recordError } = await admin.rpc("record_creator_pro_subscription", {
      p_creator_id: user.id,
      p_environment: config.environment,
      p_provider_subscription_id: created.id,
      p_plan_id: created.plan_id,
      p_provider_status: created.status,
    });
    if (recordError) {
      // Another request won the race (or the record failed): never leave an unpaid duplicate.
      await cancelProSubscription(config, created.id, false).catch(() => undefined);
      if (recordError.code === "SBDUP") {
        return billingJson({ error: "A subscription checkout is already in progress. Refresh the page.", code: "subscription_in_progress" }, 409);
      }
      console.error("A new Pro subscription could not be recorded.", { code: recordError.code });
      return billingJson({ error: "Your subscription could not be started. Please try again." }, 500);
    }
    return checkoutResponse(config, plan, created, user.email);
  } catch (error) {
    if (error instanceof RazorpayApiError) {
      return billingJson({ error: "Razorpay is unavailable right now. Please try again shortly." }, 502);
    }
    return billingJson({ error: "Your subscription could not be started. Please try again." }, 500);
  }
}
