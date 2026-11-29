import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabasePublicClient: vi.fn(),
  checkFreeProductRateLimit: vi.fn(),
  getStorefrontCheckoutAvailability: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.createSupabaseAdminClient }));
vi.mock("@/lib/supabase/public", () => ({ createSupabasePublicClient: mocks.createSupabasePublicClient }));
vi.mock("@/lib/free-products/server", () => ({ checkFreeProductRateLimit: mocks.checkFreeProductRateLimit }));
vi.mock("@/lib/cart/server", () => ({
  getStorefrontCheckoutAvailability: mocks.getStorefrontCheckoutAvailability,
}));

import { POST } from "@/app/api/cart/validate/route";

const first = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const second = "a5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const gone = "b5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";

function publicClient(products: Record<string, unknown>[], storefront: Record<string, unknown> | null = {
  store_name: "Creator A",
  username: "creator-a",
}) {
  const filters: [string, unknown][] = [];
  return {
    filters,
    from: vi.fn((table: string) => {
      const builder = {
        select: vi.fn(() => builder),
        eq: vi.fn((column: string, value: unknown) => {
          filters.push([column, value]);
          return builder;
        }),
        in: vi.fn(async () => ({ data: products, error: null })),
        maybeSingle: vi.fn(async () => ({ data: table === "published_storefronts" ? storefront : null, error: null })),
      };
      return builder;
    }),
    storage: {
      from: vi.fn(() => ({
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.example.test/${path}` } }),
      })),
    },
  };
}

function request(body: unknown) {
  return new Request("https://cloverloop.test/api/cart/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "192.0.2.4" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createSupabaseAdminClient.mockReturnValue({});
  mocks.checkFreeProductRateLimit.mockResolvedValue(true);
  mocks.getStorefrontCheckoutAvailability.mockResolvedValue({ enabled: true, creatorPaymentNotConfigured: false });
});

describe("POST /api/cart/validate", () => {
  it("returns current server prices and flags products that are no longer for sale", async () => {
    const client = publicClient([
      { id: first, name: "Guide", is_free: false, price_paise: 29900, compare_at_price_paise: 49900, cover_image_path: "a.webp" },
      { id: second, name: "Freebie", is_free: true, price_paise: 0, compare_at_price_paise: null, cover_image_path: null },
    ]);
    mocks.createSupabasePublicClient.mockReturnValue(client);

    const response = await POST(request({ storefrontUsername: "Creator-A", productIds: [first, second, gone] }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(client.filters).toContainEqual(["username", "creator-a"]);
    expect(body.items).toEqual([
      {
        productId: first,
        name: "Guide",
        pricePaise: 29900,
        compareAtPricePaise: 49900,
        coverImageUrl: "https://cdn.example.test/a.webp",
      },
    ]);
    expect(body.unavailableProductIds).toEqual([second, gone]);
    expect(body.checkout).toEqual({ enabled: true, creatorPaymentNotConfigured: false });
    expect(mocks.checkFreeProductRateLimit).toHaveBeenCalledWith({}, [{ key: "cart-validate:192.0.2.4", maxRequests: 120 }]);
  });

  it("drops an original price that is not above the selling price", async () => {
    mocks.createSupabasePublicClient.mockReturnValue(publicClient([
      { id: first, name: "Guide", is_free: false, price_paise: 29900, compare_at_price_paise: 19900, cover_image_path: null },
    ]));

    const body = await (await POST(request({ storefrontUsername: "creator-a", productIds: [first] }))).json();

    expect(body.items[0].compareAtPricePaise).toBeNull();
  });

  it("marks every product unavailable when the storefront is gone", async () => {
    mocks.createSupabasePublicClient.mockReturnValue(publicClient([], null));

    const response = await POST(request({ storefrontUsername: "creator-a", productIds: [first] }));

    expect(response.status).toBe(404);
    expect((await response.json()).unavailableProductIds).toEqual([first]);
  });

  it.each([
    ["duplicates", { storefrontUsername: "creator-a", productIds: [first, first] }],
    ["too many products", { storefrontUsername: "creator-a", productIds: Array.from({ length: 21 }, () => first) }],
    ["a bad username", { storefrontUsername: "../admin", productIds: [first] }],
    ["no products", { storefrontUsername: "creator-a", productIds: [] }],
  ])("rejects %s", async (_label, body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(mocks.checkFreeProductRateLimit).not.toHaveBeenCalled();
  });

  it("rate limits repeated validation", async () => {
    mocks.createSupabasePublicClient.mockReturnValue(publicClient([]));
    mocks.checkFreeProductRateLimit.mockResolvedValue(false);

    const response = await POST(request({ storefrontUsername: "creator-a", productIds: [first] }));

    expect(response.status).toBe(429);
  });
});
