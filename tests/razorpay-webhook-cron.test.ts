import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  isRazorpayPartnerWebhookFulfillmentEnabled: vi.fn(),
  processRazorpayPartnerWebhookQueue: vi.fn(),
  processRazorpayPurchaseEmailQueue: vi.fn(),
  processRazorpayCommissionAuthorisationEmailQueue: vi.fn(),
  processCheerConfirmationEmails: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocks.createSupabaseAdminClient,
}));

vi.mock("@/lib/razorpay/checkout", () => ({
  isRazorpayPartnerWebhookFulfillmentEnabled:
    mocks.isRazorpayPartnerWebhookFulfillmentEnabled,
}));

vi.mock("@/lib/razorpay/webhook-fulfillment", () => ({
  processRazorpayPartnerWebhookQueue: mocks.processRazorpayPartnerWebhookQueue,
}));

vi.mock("@/lib/razorpay/purchase-email", () => ({
  processRazorpayPurchaseEmailQueue: mocks.processRazorpayPurchaseEmailQueue,
}));

vi.mock("@/lib/razorpay/commission-authorisation-email", () => ({
  processRazorpayCommissionAuthorisationEmailQueue:
    mocks.processRazorpayCommissionAuthorisationEmailQueue,
}));

vi.mock("@/lib/cheers/server", () => ({
  processCheerConfirmationEmails: mocks.processCheerConfirmationEmails,
}));

import { GET } from "@/app/api/cron/razorpay-webhook-process/route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "cron-secret");
  mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(true);
  mocks.createSupabaseAdminClient.mockReturnValue({ rpc: vi.fn() });
  mocks.processCheerConfirmationEmails.mockResolvedValue({ claimed: 0, sent: 0, failed: 0 });
  mocks.processRazorpayPartnerWebhookQueue.mockResolvedValue({
    claimed: 2,
    processed: 1,
    ignored: 0,
    failed: 1,
  });
  mocks.processRazorpayPurchaseEmailQueue.mockResolvedValue({
    claimed: 1,
    accepted: 1,
    failed: 0,
  });
  mocks.processRazorpayCommissionAuthorisationEmailQueue.mockResolvedValue({
    claimed: 1,
    sent: 1,
    retried: 0,
    failed: 0,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/cron/razorpay-webhook-process", () => {
  it("requires the CRON_SECRET bearer token", async () => {
    const response = await GET(
      new Request("https://cloverloop.test/api/cron/razorpay-webhook-process"),
    );

    expect(response.status).toBe(401);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("processes a bounded batch only when fulfillment is configured", async () => {
    const admin = mocks.createSupabaseAdminClient();
    const response = await GET(
      new Request("https://cloverloop.test/api/cron/razorpay-webhook-process", {
        headers: { authorization: "Bearer cron-secret" },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      webhooks: {
        claimed: 2,
        processed: 1,
        ignored: 0,
        failed: 1,
      },
      purchaseEmails: {
        claimed: 1,
        accepted: 1,
        failed: 0,
      },
      commissionAuthorisationEmails: {
        claimed: 1,
        sent: 1,
        retried: 0,
        failed: 0,
      },
      cheerEmails: { claimed: 0, sent: 0, failed: 0 },
    });
    expect(mocks.processRazorpayPartnerWebhookQueue).toHaveBeenCalledWith(
      admin,
      null,
      5,
    );
    expect(mocks.processRazorpayPurchaseEmailQueue).toHaveBeenCalledWith(
      admin,
      null,
      5,
    );
    expect(mocks.processRazorpayCommissionAuthorisationEmailQueue)
      .toHaveBeenCalledWith(admin, 5);
  });

  it("fails closed when the Test Mode application webhook is not configured", async () => {
    mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(false);
    const response = await GET(
      new Request("https://cloverloop.test/api/cron/razorpay-webhook-process", {
        headers: { authorization: "Bearer cron-secret" },
      }),
    );

    expect(response.status).toBe(503);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
  });
});
