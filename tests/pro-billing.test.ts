import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getProBillingConfig, getProBillingWebhookSecrets } from "@/lib/billing/config";
import {
  parseProPlan,
  parseSubscription,
  subscriptionSyncArgs,
  verifySubscriptionCheckoutSignature,
} from "@/lib/billing/razorpay-billing";
import {
  canCancelSubscription,
  canStartSubscription,
  parseProBillingState,
  subscriptionPhase,
  type ProSubscriptionView,
} from "@/lib/billing/subscription-view";

afterEach(() => {
  vi.unstubAllEnvs();
});

function stubLive() {
  vi.stubEnv("RAZORPAY_OAUTH_MODE", "live");
  vi.stubEnv("RAZORPAY_BILLING_LIVE_KEY_ID", "rzp_live_ABC123");
  vi.stubEnv("RAZORPAY_BILLING_LIVE_KEY_SECRET", "live-secret");
  vi.stubEnv("RAZORPAY_PRO_CREATOR_LIVE_PLAN_ID", "plan_LIVE1");
}

describe("Pro billing configuration", () => {
  it("uses the credentials for the current Razorpay mode", () => {
    stubLive();
    expect(getProBillingConfig()).toEqual({
      environment: "live",
      keyId: "rzp_live_ABC123",
      keySecret: "live-secret",
      planId: "plan_LIVE1",
    });
  });

  it("refuses keys from the other mode, so test deployments can't charge real cards", () => {
    stubLive();
    vi.stubEnv("RAZORPAY_BILLING_LIVE_KEY_ID", "rzp_test_ABC123");
    expect(getProBillingConfig()).toBeNull();
    vi.stubEnv("RAZORPAY_OAUTH_MODE", "test");
    vi.stubEnv("RAZORPAY_BILLING_TEST_KEY_ID", "rzp_live_ABC123");
    vi.stubEnv("RAZORPAY_BILLING_TEST_KEY_SECRET", "x");
    vi.stubEnv("RAZORPAY_PRO_CREATOR_TEST_PLAN_ID", "plan_TEST1");
    expect(getProBillingConfig()).toBeNull();
  });

  it("requires a plan ID and an OAuth mode", () => {
    stubLive();
    vi.stubEnv("RAZORPAY_PRO_CREATOR_LIVE_PLAN_ID", "monthly");
    expect(getProBillingConfig()).toBeNull();
    vi.stubEnv("RAZORPAY_PRO_CREATOR_LIVE_PLAN_ID", "plan_LIVE1");
    vi.stubEnv("RAZORPAY_OAUTH_MODE", "");
    expect(getProBillingConfig()).toBeNull();
  });

  it("lists webhook secrets per mode", () => {
    vi.stubEnv("RAZORPAY_BILLING_LIVE_WEBHOOK_SECRET", "live-hook");
    vi.stubEnv("RAZORPAY_BILLING_TEST_WEBHOOK_SECRET", "test-hook");
    expect(getProBillingWebhookSecrets()).toEqual([
      { environment: "live", secret: "live-hook" },
      { environment: "test", secret: "test-hook" },
    ]);
  });
});

describe("Razorpay subscription helpers", () => {
  it("verifies Checkout signatures over payment_id|subscription_id", () => {
    const signature = createHmac("sha256", "secret").update("pay_ABC|sub_XYZ").digest("hex");
    expect(verifySubscriptionCheckoutSignature("pay_ABC", "sub_XYZ", signature, "secret")).toBe(true);
    expect(verifySubscriptionCheckoutSignature("pay_ABC", "sub_OTHER", signature, "secret")).toBe(false);
    expect(verifySubscriptionCheckoutSignature("pay_ABC", "sub_XYZ", signature, "other-secret")).toBe(false);
    expect(verifySubscriptionCheckoutSignature("pay_ABC", "sub_XYZ", "not-hex", "secret")).toBe(false);
  });

  it("only accepts a monthly INR plan billed every month", () => {
    const plan = { id: "plan_A", period: "monthly", interval: 1, item: { name: "Pro Creator", amount: 353882, currency: "INR" } };
    expect(parseProPlan(plan, "plan_A")).toEqual({ planId: "plan_A", name: "Pro Creator", amountPaise: 353882, currency: "INR" });
    expect(parseProPlan({ ...plan, period: "yearly" }, "plan_A")).toBeNull();
    expect(parseProPlan({ ...plan, interval: 3 }, "plan_A")).toBeNull();
    expect(parseProPlan({ ...plan, item: { ...plan.item, currency: "USD" } }, "plan_A")).toBeNull();
    expect(parseProPlan(plan, "plan_B")).toBeNull();
  });

  it("converts Razorpay timestamps for the database", () => {
    const subscription = parseSubscription({
      id: "sub_A",
      plan_id: "plan_A",
      status: "active",
      current_start: 1_796_000_000,
      current_end: 1_798_592_000,
      charge_at: 1_798_592_000,
      ended_at: null,
      paid_count: 1,
    })!;
    expect(subscriptionSyncArgs("live", subscription)).toEqual({
      p_environment: "live",
      p_provider_subscription_id: "sub_A",
      p_plan_id: "plan_A",
      p_provider_status: "active",
      p_current_start: new Date(1_796_000_000_000).toISOString(),
      p_current_end: new Date(1_798_592_000_000).toISOString(),
      p_charge_at: new Date(1_798_592_000_000).toISOString(),
      p_ended_at: null,
      p_paid_count: 1,
    });
    expect(parseSubscription({ id: "nope", plan_id: "plan_A", status: "active" })).toBeNull();
  });
});

describe("subscription display", () => {
  const base: ProSubscriptionView = {
    status: "active",
    providerStatus: "active",
    environment: "live",
    currentPeriodStart: "2026-11-01T00:00:00Z",
    currentPeriodEnd: "2026-12-01T00:00:00Z",
    cancelAtPeriodEnd: false,
    cancelledAt: null,
    chargeAt: null,
    paidCount: 1,
    createdAt: "2026-11-01T00:00:00Z",
    grantsPro: true,
  };

  it("maps subscription states to what the creator can do", () => {
    expect(subscriptionPhase(null)).toBe("none");
    expect(subscriptionPhase(base)).toBe("active");
    expect(subscriptionPhase({ ...base, cancelAtPeriodEnd: true })).toBe("cancelling");
    expect(subscriptionPhase({ ...base, status: "past_due" })).toBe("payment_failed");
    expect(subscriptionPhase({ ...base, status: "pending" })).toBe("checkout_pending");
    expect(subscriptionPhase({ ...base, status: "cancelled" })).toBe("ended");
    expect(canStartSubscription(base)).toBe(false);
    expect(canStartSubscription({ ...base, status: "pending" })).toBe(true);
    expect(canStartSubscription({ ...base, status: "failed" })).toBe(true);
    expect(canCancelSubscription(base)).toBe(true);
    expect(canCancelSubscription({ ...base, cancelAtPeriodEnd: true })).toBe(false);
  });

  it("parses the creator's billing state defensively", () => {
    const state = parseProBillingState({
      subscription: { status: "active", environment: "live", cancel_at_period_end: false, grants_pro: true, paid_count: 2 },
      payments: [
        { payment_id: "pay_A", amount_paise: 353882, currency: "INR", status: "captured", paid_at: "2026-11-01T00:00:00Z" },
        { payment_id: "pay_B", amount_paise: 353882, status: "weird" },
      ],
      base_plan: "creator",
      billing_test_account: false,
    });
    expect(state.subscription?.status).toBe("active");
    expect(state.payments).toHaveLength(1);
    expect(state.basePlan).toBe("creator");
    expect(parseProBillingState(null)).toEqual({ subscription: null, payments: [], basePlan: "free", billingTestAccount: false });
  });
});
