import "server-only";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";

export type BillingEnvironment = "test" | "live";

/** CloverLoop's own Razorpay merchant credentials, used only to bill Pro Creator subscriptions. */
export type ProBillingConfig = {
  environment: BillingEnvironment;
  keyId: string;
  keySecret: string;
  planId: string;
};

function read(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

export function isProBillingEnabled(): boolean {
  return process.env.PRO_CREATOR_BILLING_ENABLED?.trim() === "true";
}

/**
 * Billing follows RAZORPAY_OAUTH_MODE so a test deployment can never charge real money. Keys must
 * match the mode (rzp_test_… / rzp_live_…); anything inconsistent disables billing.
 */
export function getProBillingConfig(
  environment: BillingEnvironment | null = getRazorpayOAuthMode(),
): ProBillingConfig | null {
  if (!environment) return null;
  const mode = environment.toUpperCase();
  const keyId = read(`RAZORPAY_BILLING_${mode}_KEY_ID`);
  const keySecret = read(`RAZORPAY_BILLING_${mode}_KEY_SECRET`);
  const planId = read(`RAZORPAY_PRO_CREATOR_${mode}_PLAN_ID`);
  if (
    !keyId ||
    !keySecret ||
    !planId ||
    !new RegExp(`^rzp_${environment}_[A-Za-z0-9]+$`).test(keyId) ||
    !/^plan_[A-Za-z0-9]+$/.test(planId)
  ) {
    return null;
  }
  return { environment, keyId, keySecret, planId };
}

/** Webhook secrets for every configured mode; the matching secret identifies the event's mode. */
export function getProBillingWebhookSecrets(): { environment: BillingEnvironment; secret: string }[] {
  return (["live", "test"] as const).flatMap((environment) => {
    const secret = read(`RAZORPAY_BILLING_${environment.toUpperCase()}_WEBHOOK_SECRET`);
    return secret ? [{ environment, secret }] : [];
  });
}
