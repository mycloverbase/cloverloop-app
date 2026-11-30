import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  checkFreeProductRateLimit: vi.fn(),
  getFreeProductDeliveryConfig: vi.fn(),
  getRazorpayCheckoutConnection: vi.fn(),
  getRazorpayApplicationConfig: vi.fn(),
  getRazorpayOAuthMode: vi.fn(),
  hashCheckoutToken: vi.fn(),
  isRazorpayCheckoutEnabled: vi.fn(),
  isRazorpayPartnerWebhookFulfillmentEnabled: vi.fn(),
  isRazorpayPurchaseEmailDeliveryConfigured: vi.fn(),
  isValidCheckoutToken: vi.fn(),
  normalizeCustomerEmail: vi.fn(),
  razorpayApiRequest: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocks.createSupabaseAdminClient,
}));

vi.mock("@/lib/free-products/server", () => ({
  checkFreeProductRateLimit: mocks.checkFreeProductRateLimit,
}));

vi.mock("@/lib/razorpay/checkout", () => ({
  getFreeProductDeliveryConfig: mocks.getFreeProductDeliveryConfig,
  getRazorpayCheckoutConnection: mocks.getRazorpayCheckoutConnection,
  hashCheckoutToken: mocks.hashCheckoutToken,
  isRazorpayCheckoutEnabled: mocks.isRazorpayCheckoutEnabled,
  isRazorpayPartnerWebhookFulfillmentEnabled:
    mocks.isRazorpayPartnerWebhookFulfillmentEnabled,
  isValidCheckoutToken: mocks.isValidCheckoutToken,
  normalizeCustomerEmail: mocks.normalizeCustomerEmail,
  razorpayApiRequest: mocks.razorpayApiRequest,
}));

vi.mock("@/lib/razorpay/oauth", () => ({
  getRazorpayApplicationConfig: mocks.getRazorpayApplicationConfig,
  getRazorpayOAuthMode: mocks.getRazorpayOAuthMode,
}));

vi.mock("@/lib/razorpay/purchase-email", () => ({
  isRazorpayPurchaseEmailDeliveryConfigured:
    mocks.isRazorpayPurchaseEmailDeliveryConfigured,
}));

import { POST } from "@/app/api/checkout/create-order/route";

const creatorConnection = {
  creatorId: "creator-a",
  accountId: "account-a",
  publicToken: "rzp_test_public",
  accessToken: "server-only-access-token",
};

const productId = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const secondProductId = "a5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";

const orderRow = {
  order_id: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
  order_number: "CL-100042",
  creator_id: "creator-a",
  storefront_id: "storefront-a",
  storefront_name: "Creator A",
  storefront_username: "creator-a",
  product_id: productId,
  amount_paise: 29900,
  currency: "INR",
  razorpay_order_id: null as string | null,
  should_create_provider_order: true,
  item_count: 1,
  items: [
    {
      order_item_id: "b5ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      product_id: productId,
      name: "Template",
      unit_price_paise: 29900,
      original_price_paise: 49900 as number | null,
      line_total_paise: 29900,
    },
  ],
};

const cartOrderRow = {
  ...orderRow,
  product_id: null,
  amount_paise: 49800,
  item_count: 2,
  items: [
    orderRow.items[0],
    {
      order_item_id: "c5ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      product_id: secondProductId,
      name: "Workbook",
      unit_price_paise: 19900,
      original_price_paise: null,
      line_total_paise: 19900,
    },
  ],
};

function createAdmin(
  row: Record<string, unknown> = orderRow,
  rpcError: { message: string; details?: string } | null = null,
) {
  return {
    rpc: vi.fn().mockResolvedValue({ data: rpcError ? null : [row], error: rpcError }),
    from: vi.fn((table: string) => {
      const query = {
        update: vi.fn(),
        select: vi.fn(),
        eq: vi.fn(),
        is: vi.fn(),
        maybeSingle: vi.fn(),
      };
      query.update.mockReturnValue(query);
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.is.mockResolvedValue({ error: null });
      query.maybeSingle.mockResolvedValue({
        data: table === "plan_entitlements"
          ? { cumulative_gross_sales_limit_paise: null }
          : null,
        error: null,
      });
      return query;
    }),
  };
}

function makeRequest(body: Record<string, unknown>) {
  return new Request("https://cloverloop.test/api/checkout/create-order", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "192.0.2.10",
    },
    body: JSON.stringify({ customerName: "Test Buyer", ...body }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RAZORPAY_OAUTH_MODE", "test");
  mocks.isRazorpayCheckoutEnabled.mockReturnValue(true);
  mocks.getRazorpayOAuthMode.mockImplementation(() => process.env.RAZORPAY_OAUTH_MODE);
  mocks.getRazorpayApplicationConfig.mockImplementation((
    applicationKey: string,
    environment: string,
  ) => ({
    applicationKey,
    clientId: `configured-${applicationKey}`,
    environment,
  }));
  mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(true);
  mocks.isRazorpayPurchaseEmailDeliveryConfigured.mockReturnValue(true);
  mocks.checkFreeProductRateLimit.mockResolvedValue(true);
  mocks.getFreeProductDeliveryConfig.mockReturnValue({
    maxDownloads: 3,
    expiryHours: 48,
  });
  mocks.getRazorpayCheckoutConnection.mockResolvedValue(creatorConnection);
  mocks.hashCheckoutToken.mockReturnValue("a".repeat(64));
  mocks.isValidCheckoutToken.mockReturnValue(true);
  mocks.normalizeCustomerEmail.mockReturnValue("buyer@example.com");
  mocks.razorpayApiRequest.mockResolvedValue({
    id: "order_test123",
    amount: 29900,
    currency: "INR",
    receipt: orderRow.order_id,
    status: "created",
  });
  mocks.createSupabaseAdminClient.mockReturnValue(createAdmin());
});

describe("POST /api/checkout/create-order", () => {
  it("creates one consolidated Razorpay order for a multi-product cart", async () => {
    mocks.createSupabaseAdminClient.mockReturnValue(createAdmin(cartOrderRow));
    mocks.razorpayApiRequest.mockResolvedValue({
      id: "order_cart123",
      amount: 49800,
      currency: "INR",
      receipt: orderRow.order_id,
      status: "created",
    });

    const response = await POST(
      makeRequest({
        productIds: [productId, secondProductId.toUpperCase()],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
        amount: 100,
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.createSupabaseAdminClient.mock.results[0].value.rpc).toHaveBeenCalledWith(
      "create_razorpay_cart_checkout_order",
      expect.objectContaining({ p_product_ids: [productId, secondProductId] }),
    );
    expect(mocks.razorpayApiRequest).toHaveBeenCalledOnce();
    const providerBody = JSON.parse(mocks.razorpayApiRequest.mock.calls[0][2].body as string);
    expect(providerBody.amount).toBe(49800);
    expect(providerBody.notes).toEqual({
      cloverloop_order_id: orderRow.order_id,
      cloverloop_order_number: "CL-100042",
      cloverloop_creator_id: "creator-a",
      cloverloop_item_count: "2",
    });
    expect(body.amount).toBe(49800);
    expect(body.productName).toBe("2 products from Creator A");
    expect(body.items.map((item: { productId: string }) => item.productId)).toEqual([productId, secondProductId]);
  });

  it("refuses an order whose items do not add up to the order total", async () => {
    mocks.createSupabaseAdminClient.mockReturnValue(createAdmin({ ...cartOrderRow, amount_paise: 100 }));

    const response = await POST(
      makeRequest({
        productIds: [productId, secondProductId],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(500);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("charges the bundle-discounted amount and records the discount in the Razorpay notes", async () => {
    const bundleRow = {
      ...cartOrderRow,
      subtotal_paise: 49800,
      bundle_discount_paise: 4980,
      bundle_min_quantity: 2,
      bundle_discount_percent: 10,
      amount_paise: 44820,
    };
    mocks.createSupabaseAdminClient.mockReturnValue(createAdmin(bundleRow));
    mocks.razorpayApiRequest.mockResolvedValue({
      id: "order_bundle123",
      amount: 44820,
      currency: "INR",
      receipt: orderRow.order_id,
      status: "created",
    });

    const response = await POST(
      makeRequest({
        productIds: [productId, secondProductId],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    const providerBody = JSON.parse(mocks.razorpayApiRequest.mock.calls[0][2].body as string);
    expect(providerBody.amount).toBe(44820);
    expect(providerBody.notes.cloverloop_bundle_discount_paise).toBe("4980");
    expect(body).toEqual(expect.objectContaining({
      amount: 44820,
      subtotal: 49800,
      bundleDiscount: 4980,
      bundleOffer: { minQuantity: 2, discountPercent: 10 },
    }));
  });

  it.each([
    ["a discount that doesn't match the total", { subtotal_paise: 49800, bundle_discount_paise: 4000, bundle_min_quantity: 2, bundle_discount_percent: 10, amount_paise: 44820 }],
    ["items that don't add up to the subtotal", { subtotal_paise: 50000, bundle_discount_paise: 5180, bundle_min_quantity: 2, bundle_discount_percent: 10, amount_paise: 44820 }],
    ["a discount without its tier", { subtotal_paise: 49800, bundle_discount_paise: 4980, bundle_min_quantity: null, bundle_discount_percent: null, amount_paise: 44820 }],
  ])("refuses a bundle order with %s", async (_label, columns) => {
    mocks.createSupabaseAdminClient.mockReturnValue(createAdmin({ ...cartOrderRow, ...columns }));

    const response = await POST(
      makeRequest({
        productIds: [productId, secondProductId],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(500);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["duplicate products", [productId, productId]],
    ["more than 20 products", Array.from({ length: 21 }, (_, index) =>
      `${index.toString(16).padStart(8, "0")}-38c3-4f4f-a20d-fc2f9192b33e`)],
    ["an empty cart", []],
    ["a malformed product ID", ["not-a-uuid"]],
  ])("rejects a cart with %s before touching the database", async (_label, productIds) => {
    const response = await POST(
      makeRequest({
        productIds,
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.createSupabaseAdminClient.mock.results[0].value.rpc).not.toHaveBeenCalled();
  });

  it("reports which cart products are no longer available", async () => {
    mocks.createSupabaseAdminClient.mockReturnValue(
      createAdmin(orderRow, { message: "product_not_available", details: `${secondProductId},unrelated` }),
    );

    const response = await POST(
      makeRequest({
        productIds: [productId, secondProductId],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Some products in your cart are no longer available. Review your cart and try again.",
      code: "products_unavailable",
      unavailableProductIds: [secondProductId],
    });
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("asks the buyer to review the cart when prices changed for an existing checkout", async () => {
    mocks.createSupabaseAdminClient.mockReturnValue(createAdmin(orderRow, { message: "cart_items_changed" }));

    const response = await POST(
      makeRequest({
        productIds: [productId],
        storefrontUsername: "creator-a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("cart_changed");
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("accepts storefront usernames that contain underscores", async () => {
    const response = await POST(
      makeRequest({
        productId,
        storefrontUsername: "creator_a",
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(200);
  });

  it("blocks orders that would exceed the creator's cumulative Free-plan sales limit", async () => {
    const admin = createAdmin(orderRow, {
      message: "free_cumulative_sales_limit_reached",
    });
    mocks.createSupabaseAdminClient.mockReturnValue(admin);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "This creator has reached the Free plan sales limit and must change plans before accepting more purchases.",
    });
    expect(mocks.getRazorpayCheckoutConnection).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("uses the database price and server-derived creator instead of client values", async () => {
    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
        creatorId: "creator-b",
        amount: 1,
        pricePaise: 1,
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.getRazorpayCheckoutConnection).toHaveBeenCalledWith("creator-a", "test");
    const providerBody = JSON.parse(
      mocks.razorpayApiRequest.mock.calls[0][2].body as string,
    );
    expect(providerBody.amount).toBe(29900);
    expect(providerBody.currency).toBe("INR");
    expect(body.publicKey).toBe("rzp_test_public");
    expect(body.customerName).toBe("Test Buyer");
    expect(body).not.toHaveProperty("accessToken");
    expect(body).not.toHaveProperty("refreshToken");
    expect(mocks.createSupabaseAdminClient.mock.results[0].value.rpc).toHaveBeenCalledWith(
      "create_razorpay_cart_checkout_order",
      expect.objectContaining({
        p_customer_name: "Test Buyer",
        p_product_ids: [productId],
        p_storefront_username: "creator-a",
      }),
    );
    const rpcArgs = mocks.createSupabaseAdminClient.mock.results[0].value.rpc.mock.calls[0][1];
    expect(rpcArgs).not.toHaveProperty("p_customer_phone");
    expect(rpcArgs).not.toHaveProperty("p_amount_paise");
    expect(body.orderNumber).toBe("CL-100042");
    expect(body.productName).toBe("Template");
    expect(body.items).toEqual([
      { productId, name: "Template", pricePaise: 29900, originalPricePaise: 49900 },
    ]);
  });

  it("reuses an existing provider order for the same checkout token", async () => {
    const admin = createAdmin({
      ...orderRow,
      razorpay_order_id: "order_existing123",
      should_create_provider_order: false,
    });
    mocks.createSupabaseAdminClient.mockReturnValue(admin);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
    expect((await response.json()).razorpayOrderId).toBe("order_existing123");
  });

  it("refuses to create an order when the creator has no matching Test Mode connection", async () => {
    mocks.getRazorpayCheckoutConnection.mockResolvedValue(null);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(409);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("creates a creator-scoped Test Mode order without account webhook registration", async () => {
    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.getRazorpayCheckoutConnection).toHaveBeenCalledWith("creator-a", "test");
    expect(mocks.razorpayApiRequest).toHaveBeenCalledWith(
      "server-only-access-token",
      "/v1/orders",
      expect.objectContaining({ method: "POST" }),
    );
    expect((await response.json()).publicKey).toBe("rzp_test_public");
  });

  it("allows a Creator checkout when only the FOUR_PERCENT OAuth app is configured", async () => {
    mocks.getRazorpayApplicationConfig.mockImplementation((
      applicationKey: string,
      environment: string,
    ) => applicationKey === "FOUR_PERCENT"
      ? { applicationKey, clientId: "four-percent-client", environment }
      : null);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.getRazorpayApplicationConfig).toHaveBeenCalledWith(
      "FOUR_PERCENT",
      "test",
    );
  });

  it("creates a Live Mode order only with its Live Mode connection and persists the environment", async () => {
    vi.stubEnv("RAZORPAY_OAUTH_MODE", "live");
    const liveConnection = {
      ...creatorConnection,
      publicToken: "rzp_live_public",
      environment: "live",
    };
    mocks.getRazorpayCheckoutConnection.mockResolvedValue(liveConnection);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.getRazorpayCheckoutConnection).toHaveBeenCalledWith(
      "creator-a",
      "live",
    );
    expect(mocks.createSupabaseAdminClient.mock.results[0].value.rpc)
      .toHaveBeenCalledWith(
        "create_razorpay_cart_checkout_order",
        expect.objectContaining({ p_environment: "live" }),
      );
    expect((await response.json()).publicKey).toBe("rzp_live_public");
  });

  it("still requires the creator's Test Mode OAuth connection", async () => {
    mocks.getRazorpayCheckoutConnection.mockResolvedValue(null);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(409);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("does not create orders when Test Mode webhook fulfillment is not configured", async () => {
    mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(false);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(503);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("does not create Live Mode orders when checkout is disabled", async () => {
    vi.stubEnv("RAZORPAY_OAUTH_MODE", "live");
    mocks.isRazorpayCheckoutEnabled.mockReturnValue(false);
    mocks.isRazorpayPartnerWebhookFulfillmentEnabled.mockReturnValue(true);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(503);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("rejects unpublished, free, deleted, or otherwise unavailable products", async () => {
    const admin = createAdmin();
    admin.rpc.mockResolvedValue({
      data: null,
      error: { message: "product_not_available" },
    });
    mocks.createSupabaseAdminClient.mockReturnValue(admin);

    const response = await POST(
      makeRequest({
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(404);
    expect(mocks.getRazorpayCheckoutConnection).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("does not call Razorpay while the feature gate is off", async () => {
    mocks.isRazorpayCheckoutEnabled.mockReturnValue(false);

    const response = await POST(makeRequest({}));

    expect(response.status).toBe(503);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("does not create payable orders without configured email delivery", async () => {
    mocks.isRazorpayPurchaseEmailDeliveryConfigured.mockReturnValue(false);
    const response = await POST(makeRequest({
      productId: orderRow.product_id,
      storefrontUsername: orderRow.storefront_username,
      email: "buyer@example.com",
      checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
    }));

    expect(response.status).toBe(503);
    expect(mocks.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("requires a full name and never forwards a phone number", async () => {
    const response = await POST(
      makeRequest({
        customerName: "   ",
        productId: orderRow.product_id,
        storefrontUsername: orderRow.storefront_username,
        email: "buyer@example.com",
        customerPhone: "+1-555-555-5555",
        checkoutToken: "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e",
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.createSupabaseAdminClient).toHaveBeenCalledOnce();
    expect(mocks.createSupabaseAdminClient.mock.results[0].value.rpc).not.toHaveBeenCalled();
  });
});
