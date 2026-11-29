import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocks.createSupabaseAdminClient,
}));

import { POST } from "@/app/api/purchase-download/email/route";
import {
  createEntitlementDownloadTicket,
  createPurchaseDownloadTicket,
} from "@/lib/razorpay/purchase-email";

const orderId = "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const entitlementId = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";

type Filters = { table: string; eq: [string, unknown][] };

function createAdmin(
  expiresAt: string,
  options: { entitlement?: Record<string, unknown> | null; entitlementError?: { code: string } } = {},
) {
  const queries: Filters[] = [];
  const rows: Record<string, unknown> = {
    product_purchase_entitlements: options.entitlement === undefined
      ? {
          id: entitlementId,
          order_id: orderId,
          creator_id: "creator-a",
          storefront_id: "storefront-a",
          product_id: "product-b",
          expires_at: expiresAt,
          status: "active",
          download_count: 1,
          max_downloads: 3,
        }
      : options.entitlement,
    razorpay_checkout_orders: { order_status: "paid", fulfillment_status: "ready" },
    storefront_products: { file_path: "creator-a/product-b/private.zip", file_name: "pack.zip" },
    creator_storefronts: { id: "storefront-a" },
  };
  const client = {
    from: vi.fn((table: string) => {
      const filters: Filters = { table, eq: [] };
      queries.push(filters);
      const builder = {
        select: vi.fn(() => builder),
        eq: vi.fn((column: string, value: unknown) => {
          filters.eq.push([column, value]);
          return builder;
        }),
        is: vi.fn(() => builder),
        maybeSingle: vi.fn(async () =>
          table === "product_purchase_entitlements" && options.entitlementError
            ? { data: null, error: options.entitlementError }
            : { data: rows[table], error: null }),
      };
      return builder;
    }),
    storage: {
      from: vi.fn(() => ({
        createSignedUrl: vi.fn().mockResolvedValue({
          data: { signedUrl: "https://storage.example.test/signed-pack" },
          error: null,
        }),
      })),
    },
    rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
  };
  return { client, queries };
}

function request(body: unknown) {
  return new Request("https://cloverloop.test/api/purchase-download/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PURCHASE_DOWNLOAD_LINK_SECRET", "test-purchase-link-secret-that-is-long-enough");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/purchase-download/email with per-product links", () => {
  it("downloads the linked product of a multi-product order and counts only that entitlement", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createEntitlementDownloadTicket(orderId, entitlementId, expiresAt);
    const { client, queries } = createAdmin(new Date(expiresAt * 1000).toISOString());
    mocks.createSupabaseAdminClient.mockReturnValue(client);

    const response = await POST(request({ orderId, entitlementId, expiresAt, signature }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ downloadUrl: "https://storage.example.test/signed-pack" });
    const entitlementQuery = queries.find((query) => query.table === "product_purchase_entitlements")!;
    expect(entitlementQuery.eq).toEqual([["order_id", orderId], ["id", entitlementId]]);
    const orderQuery = queries.find((query) => query.table === "razorpay_checkout_orders")!;
    expect(orderQuery.eq.map(([column]) => column)).not.toContain("product_id");
    expect(client.rpc).toHaveBeenCalledWith("record_paid_product_download_by_entitlement", {
      p_order_id: orderId,
      p_entitlement_id: entitlementId,
    });
    expect(client.rpc).not.toHaveBeenCalledWith("record_paid_product_download_by_order", expect.anything());
  });

  it("rejects an order-level signature presented with an entitlement ID", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createPurchaseDownloadTicket(orderId, expiresAt);
    const { client } = createAdmin(new Date(expiresAt * 1000).toISOString());
    mocks.createSupabaseAdminClient.mockReturnValue(client);

    const response = await POST(request({ orderId, entitlementId, expiresAt, signature }));

    expect(response.status).toBe(400);
    expect(client.from).not.toHaveBeenCalled();
  });

  it("refuses links whose expiry no longer matches the entitlement", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createEntitlementDownloadTicket(orderId, entitlementId, expiresAt);
    const { client } = createAdmin(new Date((expiresAt + 600) * 1000).toISOString());
    mocks.createSupabaseAdminClient.mockReturnValue(client);

    const response = await POST(request({ orderId, entitlementId, expiresAt, signature }));

    expect(response.status).toBe(410);
    expect(client.storage.from).not.toHaveBeenCalled();
  });

  it("refuses exhausted downloads", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createEntitlementDownloadTicket(orderId, entitlementId, expiresAt);
    const { client } = createAdmin(new Date(expiresAt * 1000).toISOString(), {
      entitlement: {
        id: entitlementId,
        order_id: orderId,
        creator_id: "creator-a",
        storefront_id: "storefront-a",
        product_id: "product-b",
        expires_at: new Date(expiresAt * 1000).toISOString(),
        status: "active",
        download_count: 3,
        max_downloads: 3,
      },
    });
    mocks.createSupabaseAdminClient.mockReturnValue(client);

    const response = await POST(request({ orderId, entitlementId, expiresAt, signature }));

    expect(response.status).toBe(410);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("asks buyers with an old order-level link for a multi-product order to use the latest email", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const signature = createPurchaseDownloadTicket(orderId, expiresAt);
    const { client } = createAdmin(new Date(expiresAt * 1000).toISOString(), {
      entitlementError: { code: "PGRST116" },
    });
    mocks.createSupabaseAdminClient.mockReturnValue(client);

    const response = await POST(request({ orderId, expiresAt, signature }));

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("Use the download links from your most recent purchase email.");
    expect(client.storage.from).not.toHaveBeenCalled();
  });
});
