export type SubscriptionStatus = "pending" | "active" | "past_due" | "cancelled" | "expired" | "failed";

export type ProSubscriptionView = {
  status: SubscriptionStatus;
  providerStatus: string | null;
  environment: "test" | "live";
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  chargeAt: string | null;
  paidCount: number;
  createdAt: string;
  grantsPro: boolean;
};

export type ProBillingPayment = {
  paymentId: string;
  amountPaise: number;
  currency: string;
  status: "authorized" | "captured" | "failed" | "refunded";
  paidAt: string | null;
  createdAt: string;
};

export type ProBillingState = {
  subscription: ProSubscriptionView | null;
  payments: ProBillingPayment[];
  basePlan: "creator" | "free";
  billingTestAccount: boolean;
};

type Row = Record<string, unknown>;

const statuses: SubscriptionStatus[] = ["pending", "active", "past_due", "cancelled", "expired", "failed"];
const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export function parseProBillingState(value: unknown): ProBillingState {
  const row = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Row;
  const raw = row.subscription && typeof row.subscription === "object" ? row.subscription as Row : null;
  const subscription: ProSubscriptionView | null = raw && statuses.includes(raw.status as SubscriptionStatus)
    ? {
        status: raw.status as SubscriptionStatus,
        providerStatus: text(raw.provider_status),
        environment: raw.environment === "test" ? "test" : "live",
        currentPeriodStart: text(raw.current_period_start),
        currentPeriodEnd: text(raw.current_period_end),
        cancelAtPeriodEnd: raw.cancel_at_period_end === true,
        cancelledAt: text(raw.cancelled_at),
        chargeAt: text(raw.charge_at),
        paidCount: typeof raw.paid_count === "number" ? raw.paid_count : 0,
        createdAt: text(raw.created_at) ?? new Date(0).toISOString(),
        grantsPro: raw.grants_pro === true,
      }
    : null;
  const payments = (Array.isArray(row.payments) ? row.payments as Row[] : []).flatMap((payment): ProBillingPayment[] => {
    const paymentId = text(payment.payment_id);
    const status = payment.status;
    if (!paymentId || typeof payment.amount_paise !== "number" ||
        (status !== "authorized" && status !== "captured" && status !== "failed" && status !== "refunded")) return [];
    return [{
      paymentId,
      amountPaise: payment.amount_paise,
      currency: text(payment.currency) ?? "INR",
      status,
      paidAt: text(payment.paid_at),
      createdAt: text(payment.created_at) ?? new Date(0).toISOString(),
    }];
  });
  return {
    subscription,
    payments,
    basePlan: row.base_plan === "creator" ? "creator" : "free",
    billingTestAccount: row.billing_test_account === true,
  };
}

export type SubscriptionPhase =
  | "none"
  | "checkout_pending"
  | "active"
  | "cancelling"
  | "payment_failed"
  | "ended";

/** What the creator should see for their latest subscription. */
export function subscriptionPhase(subscription: ProSubscriptionView | null): SubscriptionPhase {
  if (!subscription) return "none";
  switch (subscription.status) {
    case "pending":
      return "checkout_pending";
    case "active":
      return subscription.cancelAtPeriodEnd ? "cancelling" : "active";
    case "past_due":
      return subscription.cancelAtPeriodEnd ? "cancelling" : "payment_failed";
    default:
      return "ended";
  }
}

/** A creator can start a subscription when none is current (pending checkouts are resumed). */
export function canStartSubscription(subscription: ProSubscriptionView | null): boolean {
  const phase = subscriptionPhase(subscription);
  return phase === "none" || phase === "ended" || phase === "checkout_pending";
}

export function canCancelSubscription(subscription: ProSubscriptionView | null): boolean {
  const phase = subscriptionPhase(subscription);
  return phase === "active" || phase === "payment_failed";
}
