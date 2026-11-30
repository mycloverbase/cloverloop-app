import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RazorpayApiError } from "@/lib/razorpay/checkout";
import type { BillingEnvironment, ProBillingConfig } from "@/lib/billing/config";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

const API_BASE = "https://api.razorpay.com";
/** Monthly billing cycles authorised up front (10 years); the creator can cancel at any time. */
const PRO_SUBSCRIPTION_TOTAL_COUNT = 120;

export type ProPlan = {
  planId: string;
  name: string;
  amountPaise: number;
  currency: "INR";
};

export type RazorpaySubscription = {
  id: string;
  plan_id: string;
  status: string;
  current_start: number | null;
  current_end: number | null;
  charge_at: number | null;
  ended_at: number | null;
  paid_count: number;
  notes?: Record<string, unknown> | unknown[];
};

export type RazorpayPayment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  invoice_id: string | null;
  created_at: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export async function billingApiRequest<T>(
  config: ProBillingConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const credentials = Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64");
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      let code: string | undefined;
      try {
        const body: unknown = await response.json();
        const error = isRecord(body) && isRecord(body.error) ? body.error : null;
        code = typeof error?.code === "string" ? error.code.slice(0, 80) : undefined;
      } catch {
        // Ignore unreadable error bodies.
      }
      console.error("Razorpay billing request failed.", { path: path.replace(/\/(sub|plan|pay)_[A-Za-z0-9]+/g, "/$1_…"), status: response.status, code });
      throw new RazorpayApiError(response.status, code ? { code } : {});
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof RazorpayApiError) throw error;
    console.error("Razorpay billing request could not be completed.");
    throw new RazorpayApiError(0);
  } finally {
    clearTimeout(timeout);
  }
}

/** Validates the configured Razorpay plan: monthly, every 1 month, INR. */
export function parseProPlan(value: unknown, planId: string): ProPlan | null {
  if (!isRecord(value) || value.id !== planId || value.period !== "monthly" || value.interval !== 1) return null;
  const item = isRecord(value.item) ? value.item : null;
  if (
    !item ||
    item.currency !== "INR" ||
    typeof item.amount !== "number" ||
    !Number.isSafeInteger(item.amount) ||
    item.amount < 100 ||
    item.active === false
  ) return null;
  return {
    planId,
    name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 80) : "Pro Creator",
    amountPaise: item.amount,
    currency: "INR",
  };
}

const planCache = new Map<string, { plan: ProPlan; expires: number }>();

export async function fetchProPlan(config: ProBillingConfig): Promise<ProPlan | null> {
  const cacheKey = `${config.environment}:${config.planId}`;
  const cached = planCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.plan;
  try {
    const plan = parseProPlan(await billingApiRequest<unknown>(config, `/v1/plans/${config.planId}`), config.planId);
    if (!plan) {
      console.error("The configured Pro Creator Razorpay plan is not a monthly INR plan.");
      return null;
    }
    planCache.set(cacheKey, { plan, expires: Date.now() + 10 * 60 * 1000 });
    return plan;
  } catch {
    return null;
  }
}

export function parseSubscription(value: unknown): RazorpaySubscription | null {
  if (!isRecord(value) || typeof value.id !== "string" || !/^sub_[A-Za-z0-9]+$/.test(value.id)) return null;
  if (typeof value.plan_id !== "string" || typeof value.status !== "string") return null;
  return {
    id: value.id,
    plan_id: value.plan_id,
    status: value.status,
    current_start: nullableInteger(value.current_start),
    current_end: nullableInteger(value.current_end),
    charge_at: nullableInteger(value.charge_at),
    ended_at: nullableInteger(value.ended_at),
    paid_count: nullableInteger(value.paid_count) ?? 0,
    notes: isRecord(value.notes) ? value.notes : undefined,
  };
}

export function parsePayment(value: unknown): RazorpayPayment | null {
  if (!isRecord(value) || typeof value.id !== "string" || !/^pay_[A-Za-z0-9]+$/.test(value.id)) return null;
  if (typeof value.amount !== "number" || typeof value.currency !== "string" || typeof value.status !== "string") return null;
  return {
    id: value.id,
    amount: value.amount,
    currency: value.currency,
    status: value.status,
    invoice_id: typeof value.invoice_id === "string" && /^inv_[A-Za-z0-9]+$/.test(value.invoice_id) ? value.invoice_id : null,
    created_at: nullableInteger(value.created_at) ?? Math.floor(Date.now() / 1000),
  };
}

export async function createProSubscription(config: ProBillingConfig, creatorId: string): Promise<RazorpaySubscription> {
  const subscription = parseSubscription(await billingApiRequest<unknown>(config, "/v1/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      plan_id: config.planId,
      total_count: PRO_SUBSCRIPTION_TOTAL_COUNT,
      quantity: 1,
      customer_notify: 1,
      notes: {
        cloverloop_creator_id: creatorId,
        cloverloop_environment: config.environment,
        cloverloop_product: "pro_creator",
      },
    }),
  }));
  if (!subscription || subscription.plan_id !== config.planId || subscription.status !== "created") {
    throw new RazorpayApiError(502, { code: "unexpected_subscription_response" });
  }
  return subscription;
}

export async function fetchProSubscription(config: ProBillingConfig, subscriptionId: string): Promise<RazorpaySubscription> {
  const subscription = parseSubscription(await billingApiRequest<unknown>(config, `/v1/subscriptions/${subscriptionId}`));
  if (!subscription || subscription.id !== subscriptionId) {
    throw new RazorpayApiError(502, { code: "unexpected_subscription_response" });
  }
  return subscription;
}

export async function cancelProSubscription(
  config: ProBillingConfig,
  subscriptionId: string,
  atCycleEnd: boolean,
): Promise<RazorpaySubscription> {
  const subscription = parseSubscription(await billingApiRequest<unknown>(config, `/v1/subscriptions/${subscriptionId}/cancel`, {
    method: "POST",
    body: JSON.stringify({ cancel_at_cycle_end: atCycleEnd ? 1 : 0 }),
  }));
  if (!subscription || subscription.id !== subscriptionId) {
    throw new RazorpayApiError(502, { code: "unexpected_subscription_response" });
  }
  return subscription;
}

export async function fetchPayment(config: ProBillingConfig, paymentId: string): Promise<RazorpayPayment | null> {
  return parsePayment(await billingApiRequest<unknown>(config, `/v1/payments/${paymentId}`));
}

/** Razorpay Checkout subscription signature: HMAC-SHA256(payment_id|subscription_id, key secret). */
export function verifySubscriptionCheckoutSignature(
  paymentId: string,
  subscriptionId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (
    !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
    !/^sub_[A-Za-z0-9]+$/.test(subscriptionId) ||
    !/^[a-f0-9]{64}$/i.test(signature)
  ) return false;
  const expected = createHmac("sha256", keySecret).update(`${paymentId}|${subscriptionId}`).digest();
  const provided = Buffer.from(signature, "hex");
  return provided.length === expected.length && timingSafeEqual(expected, provided);
}

const toIso = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());

export function subscriptionSyncArgs(environment: BillingEnvironment, subscription: RazorpaySubscription) {
  return {
    p_environment: environment,
    p_provider_subscription_id: subscription.id,
    p_plan_id: subscription.plan_id,
    p_provider_status: subscription.status,
    p_current_start: toIso(subscription.current_start),
    p_current_end: toIso(subscription.current_end),
    p_charge_at: toIso(subscription.charge_at),
    p_ended_at: toIso(subscription.ended_at),
    p_paid_count: subscription.paid_count,
  };
}

export type SyncResult = { result: string; status?: string; plan?: string; creator_id?: string };

/** Applies a subscription entity to the database. The entity must come from Razorpay's API. */
export async function applySubscription(
  admin: AdminClient,
  config: ProBillingConfig,
  subscription: RazorpaySubscription,
): Promise<SyncResult> {
  if (subscription.plan_id !== config.planId) return { result: "other_plan" };
  const { data, error } = await admin.rpc("sync_creator_subscription", subscriptionSyncArgs(config.environment, subscription));
  if (error) {
    console.error("Pro subscription state could not be saved.", { code: error.code });
    throw new Error("subscription_sync_failed");
  }
  return isRecord(data) && typeof data.result === "string" ? data as SyncResult : { result: "unknown" };
}

export async function syncProSubscription(
  admin: AdminClient,
  config: ProBillingConfig,
  subscriptionId: string,
): Promise<SyncResult> {
  return applySubscription(admin, config, await fetchProSubscription(config, subscriptionId));
}

export async function recordSubscriptionPayment(
  admin: AdminClient,
  environment: BillingEnvironment,
  subscriptionId: string,
  payment: RazorpayPayment,
): Promise<void> {
  if (!["authorized", "captured", "failed", "refunded"].includes(payment.status) || payment.currency !== "INR" || payment.amount <= 0) {
    return;
  }
  const { error } = await admin.rpc("record_creator_subscription_payment", {
    p_environment: environment,
    p_provider_subscription_id: subscriptionId,
    p_payment_id: payment.id,
    p_invoice_id: payment.invoice_id,
    p_amount_paise: payment.amount,
    p_currency: payment.currency,
    p_status: payment.status,
    p_paid_at: payment.status === "captured" || payment.status === "refunded" ? new Date(payment.created_at * 1000).toISOString() : null,
  });
  if (error) {
    console.error("Pro subscription payment could not be recorded.", { code: error.code });
    throw new Error("subscription_payment_record_failed");
  }
}
