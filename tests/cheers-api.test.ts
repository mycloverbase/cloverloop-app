import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  checkFreeProductRateLimit: vi.fn(),
  getRazorpayCheckoutConnection: vi.fn(),
  razorpayApiRequest: vi.fn(),
  isRazorpayCheckoutEnabled: vi.fn(),
  isRazorpayPartnerWebhookFulfillmentEnabled: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.createSupabaseAdminClient }));
vi.mock("@/lib/supabase/public", () => ({ createSupabasePublicClient: vi.fn() }));
vi.mock("@/lib/free-products/server", () => ({ checkFreeProductRateLimit: mocks.checkFreeProductRateLimit }));
vi.mock("@/lib/razorpay/oauth", () => ({ getRazorpayOAuthMode: () => "test" }));
vi.mock("@/lib/razorpay/checkout", () => ({
  getRazorpayCheckoutConnection: mocks.getRazorpayCheckoutConnection,
  razorpayApiRequest: mocks.razorpayApiRequest,
  isRazorpayCheckoutEnabled: mocks.isRazorpayCheckoutEnabled,
  isRazorpayPartnerWebhookFulfillmentEnabled: mocks.isRazorpayPartnerWebhookFulfillmentEnabled,
  hashCheckoutToken: (token: string) => `hash:${token}`,
  isValidCheckoutToken: (token: unknown) => typeof token === "string" && token.length >= 32,
  normalizeCustomerEmail: (email: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null),
}));

import { POST as createOrder } from "@/app/api/cheers/create-order/route";
import { POST as confirm } from "@/app/api/cheers/confirm/route";
import { processCheerWebhookPayment } from "@/lib/cheers/server";
import { CHEER_MIN_MESSAGE } from "@/lib/cheers/amount";

const token = "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const cheerId = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const connection = {
  creatorId: "creator-a",
  accountId: "acc_A",
  applicationKey: "ZERO_FEE",
  applicationId: "client",
  environment: "test",
  publicToken: "rzp_test_public",
  accessToken: "creator-access-token",
};

let rpc: ReturnType<typeof vi.fn>;
let cheerRow: Record<string, unknown> | null;

function admin() {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data: cheerRow, error: null })),
  };
  return { rpc, from: vi.fn(() => builder), builder };
}

const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "192.0.2.1" }, body: JSON.stringify(body) });

const giftBody = (overrides: Record<string, unknown> = {}) => ({
  storefrontUsername: "aanya",
  amountPaise: 15000,
  senderName: "Priya",
  senderEmail: "priya@example.com",
  isAnonymous: false,
  message: "Loved it",
  checkoutToken: token,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  rpc = vi.fn(async (name: string) => {
    if (name === "create_cheer_checkout") {
      return { data: { cheer_id: cheerId, creator_id: "creator-a", amount_paise: 15000, currency: "INR", razorpay_order_id: null, should_create_provider_order: true, storefront_name: "Aanya" }, error: null };
    }
    if (name === "claim_cheer_confirmation_emails") return { data: [], error: null };
    return { data: true, error: null };
  });
  cheerRow = { id: cheerId, creator_id: "creator-a", amount_paise: 15000, currency: "INR", razorpay_order_id: "order_G", razorpay_account_id: "acc_A", payment_status: "created" };
  mocks.createSupabaseAdminClient.mockReturnValue(admin());
  mocks.checkFreeProductRateLimit.mockResolvedValue(true);
  mocks.getRazorpayCheckoutConnection.mockResolvedValue(connection);
  mocks.isRazorpayCheckoutEnabled.mockReturnValue(true);
  mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(true);
});

describe("POST /api/cheers/create-order", () => {
  it("rejects amounts below ₹50 with the exact message before touching the database", async () => {
    const response = await createOrder(post("https://x.test/api/cheers/create-order", giftBody({ amountPaise: 4900 })));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: CHEER_MIN_MESSAGE, code: "amount_below_minimum" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([[0], [-5000], [150.5], ["15000"], [10_000_001]])("rejects the amount %s", async (amountPaise) => {
    const response = await createOrder(post("https://x.test/api/cheers/create-order", giftBody({ amountPaise })));
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("creates the Razorpay order on the creator's account with the gift as receipt", async () => {
    mocks.razorpayApiRequest.mockResolvedValue({ id: "order_NEW", amount: 15000, currency: "INR", receipt: cheerId });

    const response = await createOrder(post("https://x.test/api/cheers/create-order", giftBody()));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ cheerId, razorpayOrderId: "order_NEW", amountPaise: 15000, currency: "INR", publicKey: "rzp_test_public", storefrontName: "Aanya" });
    const [accessToken, path, init] = mocks.razorpayApiRequest.mock.calls[0];
    expect(accessToken).toBe("creator-access-token");
    expect(path).toBe("/v1/orders");
    expect(JSON.parse(init.body)).toMatchObject({ amount: 15000, receipt: cheerId, notes: { cloverloop_type: "cheer" } });
    expect(rpc).toHaveBeenCalledWith("attach_cheer_razorpay_order", { p_cheer_id: cheerId, p_razorpay_order_id: "order_NEW", p_failed: false });
  });

  it("drops the sender name for anonymous gifts", async () => {
    mocks.razorpayApiRequest.mockResolvedValue({ id: "order_NEW", amount: 15000, currency: "INR", receipt: cheerId });
    await createOrder(post("https://x.test/api/cheers/create-order", giftBody({ isAnonymous: true, senderName: "Priya" })));
    expect(rpc).toHaveBeenCalledWith("create_cheer_checkout", expect.objectContaining({ p_sender_name: null, p_is_anonymous: true }));
  });

  it("maps database refusals to clear errors", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "cheers_not_available" } });
    expect((await createOrder(post("https://x.test/api/cheers/create-order", giftBody()))).status).toBe(404);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "CHMIN", message: "cheer_amount_below_minimum" } });
    const low = await createOrder(post("https://x.test/api/cheers/create-order", giftBody()));
    expect((await low.json()).error).toBe(CHEER_MIN_MESSAGE);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("refuses an invalid email instead of dropping it silently", async () => {
    const response = await createOrder(post("https://x.test/api/cheers/create-order", giftBody({ senderEmail: "not-an-email" })));
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("releases the checkout when the creator can't take payments", async () => {
    mocks.getRazorpayCheckoutConnection.mockResolvedValue(null);
    const response = await createOrder(post("https://x.test/api/cheers/create-order", giftBody()));
    expect(response.status).toBe(409);
    expect(rpc).toHaveBeenCalledWith("attach_cheer_razorpay_order", expect.objectContaining({ p_failed: true }));
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });
});

describe("POST /api/cheers/confirm", () => {
  const confirmBody = { cheerId, checkoutToken: token, razorpayPaymentId: "pay_G" };

  it("records the gift only after Razorpay reports the payment captured", async () => {
    mocks.razorpayApiRequest.mockImplementation(async (_token: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_G", amount: 15000, currency: "INR", receipt: cheerId }
      : { id: "pay_G", order_id: "order_G", amount: 15000, currency: "INR", status: "captured", captured: true });

    const response = await confirm(post("https://x.test/api/cheers/confirm", confirmBody));

    expect(await response.json()).toEqual({ status: "paid" });
    expect(rpc).toHaveBeenCalledWith("record_cheer_payment", expect.objectContaining({ p_cheer_id: cheerId, p_payment_id: "pay_G", p_amount_paise: 15000 }));
  });

  it("does not record a payment for a different amount", async () => {
    mocks.razorpayApiRequest.mockImplementation(async (_token: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_G", amount: 15000, currency: "INR", receipt: cheerId }
      : { id: "pay_G", order_id: "order_G", amount: 100, currency: "INR", status: "captured", captured: true });

    const response = await confirm(post("https://x.test/api/cheers/confirm", confirmBody));

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalledWith("record_cheer_payment", expect.anything());
  });

  it("waits for capture instead of marking an authorised payment paid", async () => {
    mocks.razorpayApiRequest.mockImplementation(async (_token: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_G", amount: 15000, currency: "INR", receipt: cheerId }
      : { id: "pay_G", order_id: "order_G", amount: 15000, currency: "INR", status: "authorized", captured: false });

    const response = await confirm(post("https://x.test/api/cheers/confirm", confirmBody));

    expect(await response.json()).toEqual({ status: "pending" });
    expect(rpc).not.toHaveBeenCalledWith("record_cheer_payment", expect.anything());
  });

  it("requires the visitor's checkout token", async () => {
    cheerRow = null;
    const response = await confirm(post("https://x.test/api/cheers/confirm", confirmBody));
    expect(response.status).toBe(404);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });
});

describe("gift payments from the verified webhook queue", () => {
  it("records a captured gift payment found by its Razorpay order", async () => {
    rpc.mockImplementation(async (name: string) => name === "find_cheer_by_razorpay_order"
      ? { data: { cheer_id: cheerId, amount_paise: 15000, currency: "INR", razorpay_account_id: "acc_A", payment_status: "created" }, error: null }
      : { data: name === "claim_cheer_confirmation_emails" ? [] : true, error: null });
    mocks.razorpayApiRequest.mockImplementation(async (_token: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_G", amount: 15000, currency: "INR", receipt: cheerId }
      : { id: "pay_G", order_id: "order_G", amount: 15000, currency: "INR", status: "captured", captured: true });

    const result = await processCheerWebhookPayment(admin() as never, connection as never, {
      creator_id: "creator-a",
      environment: "test",
      razorpay_order_id: "order_G",
      razorpay_payment_id: "pay_G",
    });

    expect(result).toBe("processed");
    expect(rpc).toHaveBeenCalledWith("record_cheer_payment", expect.objectContaining({ p_cheer_id: cheerId }));
  });

  it("reports unknown orders so the queue can ignore them", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const result = await processCheerWebhookPayment(admin() as never, connection as never, {
      creator_id: "creator-a", environment: "test", razorpay_order_id: "order_X", razorpay_payment_id: "pay_X",
    });
    expect(result).toBe("not_found");
  });
});
