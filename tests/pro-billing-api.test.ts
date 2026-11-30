import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  creatorAgreementIsAccepted: vi.fn(),
  checkFreeProductRateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.createSupabaseAdminClient }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.createSupabaseServerClient }));
vi.mock("@/lib/account/creator-agreement-consent", () => ({ creatorAgreementIsAccepted: mocks.creatorAgreementIsAccepted }));
vi.mock("@/lib/free-products/server", () => ({ checkFreeProductRateLimit: mocks.checkFreeProductRateLimit }));

import { POST as subscribe } from "@/app/api/billing/pro/subscribe/route";
import { POST as verify } from "@/app/api/billing/pro/verify/route";
import { POST as webhook } from "@/app/api/webhooks/razorpay-billing/route";
import { cancelProSubscriptionAction } from "@/app/dashboard/billing/actions";

const creatorId = "aaaaaaaa-0000-4000-8000-000000000001";
const plan = { id: "plan_PRO", period: "monthly", interval: 1, item: { name: "Pro Creator", amount: 353882, currency: "INR" } };
const subscription = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  plan_id: "plan_PRO",
  status,
  current_start: status === "created" ? null : 1_796_000_000,
  current_end: status === "created" ? null : 1_798_592_000,
  charge_at: null,
  ended_at: null,
  paid_count: status === "created" ? 0 : 1,
  ...extra,
});

type RpcHandler = (name: string, args: Record<string, unknown>) => { data: unknown; error: unknown };
let rpcHandler: RpcHandler;
let razorpay: { method: string; path: string; body: unknown }[];
let razorpayResponses: Record<string, unknown>;
let admin: { rpc: ReturnType<typeof vi.fn>; from: ReturnType<typeof vi.fn> };

function routeRazorpay(method: string, path: string): unknown {
  const key = `${method} ${path}`;
  if (key in razorpayResponses) return razorpayResponses[key];
  if (method === "GET" && path === "/v1/plans/plan_PRO") return plan;
  throw new Error(`Unexpected Razorpay call ${key}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PRO_CREATOR_BILLING_ENABLED", "true");
  vi.stubEnv("RAZORPAY_OAUTH_MODE", "test");
  vi.stubEnv("RAZORPAY_BILLING_TEST_KEY_ID", "rzp_test_KEY");
  vi.stubEnv("RAZORPAY_BILLING_TEST_KEY_SECRET", "test-key-secret");
  vi.stubEnv("RAZORPAY_BILLING_TEST_WEBHOOK_SECRET", "test-webhook-secret");
  vi.stubEnv("RAZORPAY_PRO_CREATOR_TEST_PLAN_ID", "plan_PRO");
  vi.stubEnv("RAZORPAY_BILLING_LIVE_WEBHOOK_SECRET", "live-webhook-secret");
  razorpay = [];
  razorpayResponses = {};
  rpcHandler = () => ({ data: null, error: null });
  const upsert = vi.fn().mockResolvedValue({ error: null });
  admin = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => rpcHandler(name, args)),
    from: vi.fn(() => ({ upsert })),
  };
  mocks.createSupabaseAdminClient.mockReturnValue(admin);
  mocks.createSupabaseServerClient.mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: creatorId, email: "creator@example.com" } }, error: null }) },
  });
  mocks.creatorAgreementIsAccepted.mockResolvedValue(true);
  mocks.checkFreeProductRateLimit.mockResolvedValue(true);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    razorpay.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("rzp_test_KEY:test-key-secret").toString("base64")}`,
    );
    return Response.json(routeRazorpay(method, url.pathname));
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const rpcNames = () => admin.rpc.mock.calls.map(([name]) => name);

describe("POST /api/billing/pro/subscribe", () => {
  it("creates a Razorpay subscription for the configured plan and records it", async () => {
    razorpayResponses["POST /v1/subscriptions"] = subscription("sub_NEW", "created");
    rpcHandler = (name) => name === "begin_creator_pro_subscription"
      ? { data: { action: "create" }, error: null }
      : { data: { subscription_id: "x" }, error: null };

    const response = await subscribe();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ subscriptionId: "sub_NEW", keyId: "rzp_test_KEY", amountPaise: 353882, environment: "test" });
    expect(body).not.toHaveProperty("keySecret");
    const create = razorpay.find((call) => call.path === "/v1/subscriptions")!;
    expect(create.body).toMatchObject({
      plan_id: "plan_PRO",
      quantity: 1,
      notes: { cloverloop_creator_id: creatorId, cloverloop_environment: "test" },
    });
    expect(admin.rpc).toHaveBeenCalledWith("record_creator_pro_subscription", expect.objectContaining({
      p_creator_id: creatorId,
      p_provider_subscription_id: "sub_NEW",
      p_environment: "test",
    }));
  });

  it("cancels its own subscription when another checkout won the race", async () => {
    razorpayResponses["POST /v1/subscriptions"] = subscription("sub_NEW", "created");
    razorpayResponses["POST /v1/subscriptions/sub_NEW/cancel"] = subscription("sub_NEW", "cancelled");
    rpcHandler = (name) => name === "begin_creator_pro_subscription"
      ? { data: { action: "create" }, error: null }
      : { data: null, error: { code: "SBDUP", message: "subscription_in_progress" } };

    const response = await subscribe();

    expect(response.status).toBe(409);
    const cancel = razorpay.find((call) => call.path === "/v1/subscriptions/sub_NEW/cancel");
    expect(cancel?.body).toEqual({ cancel_at_cycle_end: 0 });
  });

  it("does not create a second subscription for an active subscriber", async () => {
    rpcHandler = () => ({ data: { action: "already_subscribed", provider_subscription_id: "sub_OLD" }, error: null });

    const response = await subscribe();

    expect(response.status).toBe(409);
    expect(razorpay.some((call) => call.method === "POST")).toBe(false);
  });

  it("resumes an unpaid checkout instead of creating a new one", async () => {
    razorpayResponses["GET /v1/subscriptions/sub_OPEN"] = subscription("sub_OPEN", "created");
    rpcHandler = (name) => name === "begin_creator_pro_subscription"
      ? { data: { action: "reuse", provider_subscription_id: "sub_OPEN" }, error: null }
      : { data: { result: "synced", status: "pending" }, error: null };

    const response = await subscribe();

    expect(response.status).toBe(200);
    expect((await response.json()).subscriptionId).toBe("sub_OPEN");
    expect(razorpay.some((call) => call.path === "/v1/subscriptions" && call.method === "POST")).toBe(false);
  });

  it("closes an abandoned checkout before starting a new one", async () => {
    razorpayResponses["POST /v1/subscriptions/sub_STALE/cancel"] = subscription("sub_STALE", "cancelled");
    razorpayResponses["POST /v1/subscriptions"] = subscription("sub_NEW", "created");
    rpcHandler = (name) => name === "begin_creator_pro_subscription"
      ? { data: { action: "create", stale_provider_subscription_id: "sub_STALE" }, error: null }
      : { data: { subscription_id: "x" }, error: null };

    const response = await subscribe();

    expect(response.status).toBe(200);
    // The plan lookup is cached between requests, so only the subscription calls are compared.
    expect(razorpay.filter((call) => !call.path.startsWith("/v1/plans/")).map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /v1/subscriptions/sub_STALE/cancel",
      "POST /v1/subscriptions",
    ]);
  });

  it("is unavailable until billing is enabled", async () => {
    vi.stubEnv("PRO_CREATOR_BILLING_ENABLED", "false");
    expect((await subscribe()).status).toBe(503);
    expect(razorpay).toHaveLength(0);
  });

  it("requires a signed-in creator who has accepted the Creator Agreement", async () => {
    mocks.creatorAgreementIsAccepted.mockResolvedValue(false);
    expect((await subscribe()).status).toBe(403);
    mocks.createSupabaseServerClient.mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }) },
    });
    expect((await subscribe()).status).toBe(401);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/billing/pro/verify", () => {
  const sign = (paymentId: string, subscriptionId: string) =>
    createHmac("sha256", "test-key-secret").update(`${paymentId}|${subscriptionId}`).digest("hex");
  const verifyRequest = (body: Record<string, unknown>) =>
    new Request("https://cloverloop.test/api/billing/pro/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("rejects a forged checkout result before calling Razorpay", async () => {
    const response = await verify(verifyRequest({ paymentId: "pay_A", subscriptionId: "sub_A", signature: "0".repeat(64) }));
    expect(response.status).toBe(400);
    expect(razorpay).toHaveLength(0);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("refuses a subscription that belongs to someone else", async () => {
    rpcHandler = () => ({ data: { provider_subscription_id: "sub_MINE", status: "pending" }, error: null });
    const response = await verify(verifyRequest({ paymentId: "pay_A", subscriptionId: "sub_THEIRS", signature: sign("pay_A", "sub_THEIRS") }));
    expect(response.status).toBe(403);
    expect(razorpay).toHaveLength(0);
  });

  it("syncs the subscription Razorpay reports and records the payment", async () => {
    razorpayResponses["GET /v1/subscriptions/sub_A"] = subscription("sub_A", "active");
    razorpayResponses["GET /v1/payments/pay_A"] = { id: "pay_A", amount: 353882, currency: "INR", status: "captured", invoice_id: "inv_A", created_at: 1_796_000_100 };
    rpcHandler = (name) => {
      if (name === "get_creator_subscription_for_billing") return { data: { provider_subscription_id: "sub_A", status: "pending" }, error: null };
      if (name === "sync_creator_subscription") return { data: { result: "synced", status: "active", plan: "pro_creator" }, error: null };
      return { data: true, error: null };
    };

    const response = await verify(verifyRequest({ paymentId: "pay_A", subscriptionId: "sub_A", signature: sign("pay_A", "sub_A") }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "active", plan: "pro_creator" });
    expect(admin.rpc).toHaveBeenCalledWith("sync_creator_subscription", expect.objectContaining({
      p_provider_subscription_id: "sub_A",
      p_provider_status: "active",
      p_environment: "test",
    }));
    expect(admin.rpc).toHaveBeenCalledWith("record_creator_subscription_payment", expect.objectContaining({
      p_payment_id: "pay_A",
      p_amount_paise: 353882,
      p_status: "captured",
    }));
  });
});

describe("POST /api/webhooks/razorpay-billing", () => {
  const event = (type: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    event: type,
    payload: {
      subscription: { entity: subscription("sub_A", "active") },
      ...extra,
    },
  });
  const webhookRequest = (body: string, secret: string, eventId = "evt_1") =>
    new Request("https://cloverloop.test/api/webhooks/razorpay-billing", {
      method: "POST",
      headers: {
        "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex"),
        "x-razorpay-event-id": eventId,
      },
      body,
    });

  it("rejects unsigned or wrongly signed events", async () => {
    const response = await webhook(webhookRequest(event("subscription.activated"), "attacker-secret"));
    expect(response.status).toBe(400);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("applies the state fetched from Razorpay, not the state in the payload", async () => {
    razorpayResponses["GET /v1/subscriptions/sub_A"] = subscription("sub_A", "halted");
    rpcHandler = () => ({ data: { result: "synced", status: "failed" }, error: null });

    const response = await webhook(webhookRequest(event("subscription.activated"), "test-webhook-secret"));

    expect(response.status).toBe(200);
    expect(admin.rpc).toHaveBeenCalledWith("sync_creator_subscription", expect.objectContaining({
      p_provider_status: "halted",
      p_environment: "test",
    }));
    expect(admin.from).toHaveBeenCalledWith("creator_payment_webhook_events");
  });

  it("records the payment from a charged event after fetching it", async () => {
    razorpayResponses["GET /v1/subscriptions/sub_A"] = subscription("sub_A", "active", { paid_count: 2 });
    razorpayResponses["GET /v1/payments/pay_R"] = { id: "pay_R", amount: 353882, currency: "INR", status: "captured", invoice_id: null, created_at: 1_798_592_100 };
    rpcHandler = (name) => name === "sync_creator_subscription"
      ? { data: { result: "synced", status: "active" }, error: null }
      : { data: true, error: null };

    const response = await webhook(webhookRequest(
      event("subscription.charged", { payment: { entity: { id: "pay_R", amount: 1, status: "captured" } } }),
      "test-webhook-secret",
    ));

    expect(response.status).toBe(200);
    expect(admin.rpc).toHaveBeenCalledWith("record_creator_subscription_payment", expect.objectContaining({
      p_payment_id: "pay_R",
      p_amount_paise: 353882,
    }));
  });

  it("ignores events that aren't about subscriptions", async () => {
    const response = await webhook(webhookRequest(JSON.stringify({ event: "payment.captured", payload: {} }), "test-webhook-secret"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ignored: true });
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("asks Razorpay to retry when the sync fails", async () => {
    razorpayResponses["GET /v1/subscriptions/sub_A"] = subscription("sub_A", "active");
    rpcHandler = () => ({ data: null, error: { code: "57014", message: "timeout" } });

    const response = await webhook(webhookRequest(event("subscription.charged"), "test-webhook-secret"));

    expect(response.status).toBe(500);
  });

  it("uses the mode whose secret signed the event and fails safe when that mode isn't configured", async () => {
    const response = await webhook(webhookRequest(event("subscription.activated"), "live-webhook-secret"));
    expect(response.status).toBe(503);
    expect(razorpay).toHaveLength(0);
  });
});

describe("cancelProSubscriptionAction", () => {
  it("cancels a paid subscription at the end of the period", async () => {
    razorpayResponses["POST /v1/subscriptions/sub_A/cancel"] = subscription("sub_A", "active");
    rpcHandler = (name) => {
      if (name === "get_creator_subscription_for_billing") return { data: { provider_subscription_id: "sub_A", status: "active", cancel_at_period_end: false }, error: null };
      if (name === "sync_creator_subscription") return { data: { result: "synced", status: "active" }, error: null };
      return { data: true, error: null };
    };

    const result = await cancelProSubscriptionAction();

    expect(result.ok).toBe(true);
    expect(razorpay.find((call) => call.path === "/v1/subscriptions/sub_A/cancel")?.body).toEqual({ cancel_at_cycle_end: 1 });
    expect(rpcNames()).toContain("mark_creator_subscription_cancel_requested");
  });

  it("cancels an unpaid checkout immediately", async () => {
    razorpayResponses["POST /v1/subscriptions/sub_P/cancel"] = subscription("sub_P", "cancelled");
    rpcHandler = (name) => name === "get_creator_subscription_for_billing"
      ? { data: { provider_subscription_id: "sub_P", status: "pending", cancel_at_period_end: false }, error: null }
      : { data: { result: "synced", status: "cancelled" }, error: null };

    const result = await cancelProSubscriptionAction();

    expect(result.ok).toBe(true);
    expect(razorpay.find((call) => call.path === "/v1/subscriptions/sub_P/cancel")?.body).toEqual({ cancel_at_cycle_end: 0 });
    expect(rpcNames()).not.toContain("mark_creator_subscription_cancel_requested");
  });

  it("does nothing without a current subscription", async () => {
    rpcHandler = () => ({ data: { provider_subscription_id: "sub_X", status: "cancelled", cancel_at_period_end: false }, error: null });
    const result = await cancelProSubscriptionAction();
    expect(result.ok).toBe(false);
    expect(razorpay).toHaveLength(0);
  });
});
