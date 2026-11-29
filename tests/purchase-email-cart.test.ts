import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocks.createSupabaseAdminClient,
}));

import {
  createEntitlementDownloadTicket,
  createPurchaseDownloadTicket,
  processRazorpayPurchaseEmailQueue,
  verifyEntitlementDownloadTicket,
  verifyPurchaseDownloadTicket,
} from "@/lib/razorpay/purchase-email";

const orderId = "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const firstEntitlement = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const secondEntitlement = "a5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const expiry = "2099-01-01T00:00:00.000Z";
const expirySeconds = Math.floor(new Date(expiry).getTime() / 1000);

const cartJob = {
  order_id: orderId,
  order_number: "CL-100042",
  delivery_generation: 2,
  customer_email: "buyer@example.com",
  customer_name: "Test Buyer",
  product_name: "3 products",
  storefront_name: "Test <Creator>",
  amount_paise: 59700,
  currency: "INR",
  razorpay_order_id: "order_test123",
  expires_at: expiry,
  max_downloads: 3,
  items: [
    {
      order_item_id: "i1",
      product_id: "product-1",
      name: "Guide <one>",
      unit_price_paise: 29900,
      original_price_paise: 49900,
      entitlement_id: firstEntitlement,
      expires_at: expiry,
      max_downloads: 3,
      download_count: 1,
      available: true,
    },
    {
      order_item_id: "i2",
      product_id: "product-2",
      name: "Workbook",
      unit_price_paise: 19900,
      original_price_paise: null,
      entitlement_id: secondEntitlement,
      expires_at: expiry,
      max_downloads: 3,
      download_count: 0,
      available: true,
    },
    {
      order_item_id: "i3",
      product_id: "product-3",
      name: "Retired pack",
      unit_price_paise: 9900,
      original_price_paise: null,
      entitlement_id: null,
      expires_at: null,
      max_downloads: null,
      download_count: null,
      available: false,
    },
  ],
};

type SentEmail = { subject: string; html: string; text: string };

function setup(job: Record<string, unknown>) {
  const rpc = vi.fn(async (name: string) => {
    if (name === "claim_razorpay_purchase_email_deliveries") return { data: [job], error: null };
    return { data: true, error: null };
  });
  const sent: { body: SentEmail; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
    return Response.json({ id: "email_test123" });
  }));
  return { rpc, sent };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PURCHASE_DOWNLOAD_LINK_SECRET", "test-purchase-link-secret-that-is-long-enough");
  vi.stubEnv("RESEND_API_KEY", "test-resend-key");
  vi.stubEnv("RESEND_FROM_EMAIL", "CloverLoop <hello@example.com>");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("per-product download tickets", () => {
  it("signs entitlement tickets that cannot be swapped with order tickets or other entitlements", () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt)!;
    expect(verifyEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt, signature)).toBe(true);
    expect(verifyEntitlementDownloadTicket(orderId, secondEntitlement, expiresAt, signature)).toBe(false);
    expect(verifyEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt + 1, signature)).toBe(false);
    expect(verifyPurchaseDownloadTicket(orderId, expiresAt, signature)).toBe(false);
    const orderSignature = createPurchaseDownloadTicket(orderId, expiresAt)!;
    expect(verifyEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt, orderSignature)).toBe(false);
  });

  it("rejects expired entitlement tickets", () => {
    const expiresAt = Math.floor(Date.now() / 1000) - 1;
    const signature = createEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt)!;
    expect(verifyEntitlementDownloadTicket(orderId, firstEntitlement, expiresAt, signature)).toBe(false);
  });
});

describe("consolidated purchase email", () => {
  it("sends one email with the order number, every product and a separate link per available product", async () => {
    const { rpc, sent } = setup(cartJob);

    const result = await processRazorpayPurchaseEmailQueue({ rpc } as never);

    expect(result).toEqual({ claimed: 1, accepted: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    const [{ body, headers }] = sent;
    expect(headers["Idempotency-Key"]).toBe(`purchase-${orderId}-2`);
    expect(body.subject).toBe("Your order CL-100042 is ready – 3 products from Test <Creator>");
    expect(body.html).toContain("CL-100042");
    expect(body.html).toContain("Test Buyer");
    expect(body.html).toContain("Test &lt;Creator&gt;");
    expect(body.html).toContain("Guide &lt;one&gt;");
    expect(body.html).not.toContain("Guide <one>");
    expect(body.html).toContain("₹299.00");
    expect(body.html).toContain("₹499.00");
    expect(body.html).toContain("₹597.00");
    expect(body.html).toContain("This product is no longer available");

    const links = [...body.text.matchAll(/Download: (\S+)/g)].map((match) => new URL(match[1]));
    expect(links).toHaveLength(2);
    const fragments = links.map((link) => new URLSearchParams(link.hash.slice(1)));
    expect(fragments.map((fragment) => fragment.get("entitlementId"))).toEqual([firstEntitlement, secondEntitlement]);
    for (const fragment of fragments) {
      expect(fragment.get("orderId")).toBe(orderId);
      expect(Number(fragment.get("expiresAt"))).toBe(expirySeconds);
      expect(
        verifyEntitlementDownloadTicket(
          orderId,
          fragment.get("entitlementId")!,
          expirySeconds,
          fragment.get("signature")!,
        ),
      ).toBe(true);
    }
    expect(body.text).not.toContain("access_token");
  });

  it("uses the single-product subject for one-item cart orders", async () => {
    const { rpc, sent } = setup({ ...cartJob, product_name: "Workbook", amount_paise: 19900, items: [cartJob.items[1]] });

    await processRazorpayPurchaseEmailQueue({ rpc } as never);

    expect(sent[0].body.subject).toBe("Your purchase is ready – Workbook");
    expect(sent[0].body.html).toContain("Download Product");
  });

  it("notes exhausted downloads instead of sending a link", async () => {
    const exhausted = { ...cartJob.items[0], download_count: 3, available: false };
    const { rpc, sent } = setup({ ...cartJob, items: [exhausted, cartJob.items[1]] });

    await processRazorpayPurchaseEmailQueue({ rpc } as never);

    expect(sent[0].body.text).toContain("Download limit reached.");
    expect([...sent[0].body.text.matchAll(/Download: /g)]).toHaveLength(1);
  });

  it("does not send an email when no product can be downloaded", async () => {
    const { rpc, sent } = setup({ ...cartJob, items: [cartJob.items[2]] });

    const result = await processRazorpayPurchaseEmailQueue({ rpc } as never);

    expect(sent).toHaveLength(0);
    expect(result.failed).toBe(1);
    expect(rpc).toHaveBeenCalledWith(
      "finish_razorpay_purchase_email_delivery",
      expect.objectContaining({ p_status: "failed", p_error_code: "no_downloads_available" }),
    );
  });

  it("keeps the legacy single-link email for jobs without item data", async () => {
    const legacy: Record<string, unknown> = { ...cartJob, product_name: "Creator Guide" };
    delete legacy.items;
    delete legacy.order_number;
    const { rpc, sent } = setup(legacy);

    await processRazorpayPurchaseEmailQueue({ rpc } as never);

    const link = new URL(/https?:\/\/\S+#\S+/.exec(sent[0].body.text)![0]);
    const fragment = new URLSearchParams(link.hash.slice(1));
    expect(fragment.has("entitlementId")).toBe(false);
    expect(verifyPurchaseDownloadTicket(orderId, expirySeconds, fragment.get("signature")!)).toBe(true);
  });
});
