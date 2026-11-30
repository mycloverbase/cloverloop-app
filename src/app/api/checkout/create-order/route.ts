import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isRazorpayPurchaseEmailDeliveryConfigured } from "@/lib/razorpay/purchase-email";
import {
  getFreeProductDeliveryConfig,
  getRazorpayCheckoutConnection,
  hashCheckoutToken,
  isRazorpayPartnerWebhookFulfillmentEnabled,
  isRazorpayCheckoutEnabled,
  isValidCheckoutToken,
  normalizeCustomerEmail,
  RazorpayApiError,
  razorpayApiRequest,
} from "@/lib/razorpay/checkout";
import {
  getRazorpayApplicationConfig,
  getRazorpayOAuthMode,
} from "@/lib/razorpay/oauth";

type CreatedOrder = {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
};

type CheckoutOrderItem = {
  order_item_id: string;
  product_id: string;
  name: string;
  unit_price_paise: number;
  original_price_paise: number | null;
  line_total_paise: number;
};

type CheckoutOrderRow = {
  order_id: string;
  order_number: string;
  creator_id: string;
  storefront_id: string;
  storefront_name: string;
  storefront_username: string;
  amount_paise: number;
  currency: string;
  razorpay_order_id: string | null;
  should_create_provider_order: boolean;
  item_count: number;
  items: CheckoutOrderItem[];
  // Bundle offers (20261203090000_bundle_offers.sql). Missing on databases without that migration.
  subtotal_paise?: number;
  bundle_discount_paise?: number;
  bundle_min_quantity?: number | null;
  bundle_discount_percent?: number | null;
};

const MAX_CART_ITEMS = 20;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseProductIds(body: Record<string, unknown>): string[] | null {
  const raw = Array.isArray(body.productIds)
    ? body.productIds
    : body.productId !== undefined
      ? [body.productId]
      : null;
  if (!raw || raw.length < 1 || raw.length > MAX_CART_ITEMS) return null;
  if (!raw.every((id): id is string => typeof id === "string" && uuidPattern.test(id))) return null;
  const ids = raw.map((id) => id.toLowerCase());
  return new Set(ids).size === ids.length ? ids : null;
}

function isCheckoutOrderItem(value: unknown): value is CheckoutOrderItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CheckoutOrderItem>;
  return (
    typeof item.product_id === "string" &&
    typeof item.name === "string" &&
    typeof item.unit_price_paise === "number" &&
    typeof item.line_total_paise === "number"
  );
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Items carry full prices. With a bundle offer they add up to subtotal_paise, and
 * subtotal_paise - bundle_discount_paise = amount_paise (what Razorpay charges). Without the
 * bundle columns (older database), the items must add up to amount_paise as before.
 */
function totalsReconcile(row: Partial<CheckoutOrderRow> & { items: CheckoutOrderItem[]; amount_paise: number }): boolean {
  const itemsTotal = row.items.reduce((total, item) => total + item.line_total_paise, 0);
  if (typeof row.subtotal_paise !== "number" || typeof row.bundle_discount_paise !== "number") {
    return itemsTotal === row.amount_paise;
  }
  const discount = row.bundle_discount_paise;
  const tierRecorded = typeof row.bundle_min_quantity === "number" && typeof row.bundle_discount_percent === "number";
  return (
    Number.isSafeInteger(discount) &&
    discount >= 0 &&
    itemsTotal === row.subtotal_paise &&
    row.subtotal_paise - discount === row.amount_paise &&
    row.amount_paise >= 100 &&
    (discount > 0) === tierRecorded
  );
}

function isCheckoutOrderRow(value: unknown): value is CheckoutOrderRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CheckoutOrderRow>;
  return (
    typeof row.order_id === "string" &&
    typeof row.creator_id === "string" &&
    typeof row.storefront_id === "string" &&
    typeof row.order_number === "string" &&
    typeof row.amount_paise === "number" &&
    typeof row.should_create_provider_order === "boolean" &&
    Array.isArray(row.items) &&
    row.items.length > 0 &&
    row.items.every(isCheckoutOrderItem) &&
    totalsReconcile(row as Partial<CheckoutOrderRow> & { items: CheckoutOrderItem[]; amount_paise: number })
  );
}

async function releaseProviderCreationClaim(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string,
) {
  const { error } = await admin.rpc("mark_razorpay_checkout_order_failed", {
    p_order_id: orderId,
  });
  if (error) console.error("Razorpay order creation claim could not be released.");
}

async function checkCumulativeFreeSalesLimit(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  order: CheckoutOrderRow,
): Promise<"allowed" | "limit-reached" | "unavailable"> {
  const { data: entitlement, error: entitlementError } = await admin
    .from("plan_entitlements")
    .select("cumulative_gross_sales_limit_paise")
    .eq("creator_id", order.creator_id)
    .maybeSingle();
  if (entitlementError || !entitlement) {
    console.error("Could not verify the creator's cumulative sales limit.", {
      code: entitlementError?.code ?? "not_found",
    });
    return "unavailable";
  }

  const salesLimit = entitlement.cumulative_gross_sales_limit_paise;
  if (salesLimit === null) return "allowed";
  if (typeof salesLimit !== "number" || !Number.isSafeInteger(salesLimit) || salesLimit < 0) {
    console.error("The creator's cumulative sales limit was invalid.");
    return "unavailable";
  }

  const { data: paidOrders, error: paidOrdersError } = await admin
    .from("razorpay_checkout_orders")
    .select("amount_paise")
    .eq("creator_id", order.creator_id)
    .eq("environment", "live")
    .eq("order_status", "paid")
    .eq("payment_status", "captured");
  if (paidOrdersError || !paidOrders) {
    console.error("Could not total the creator's successful live sales.", {
      code: paidOrdersError?.code ?? "not_found",
    });
    return "unavailable";
  }

  const successfulGrossSales = paidOrders.reduce((total, paidOrder) => {
    if (typeof paidOrder.amount_paise !== "number" || !Number.isSafeInteger(paidOrder.amount_paise)) {
      return Number.NaN;
    }
    return total + paidOrder.amount_paise;
  }, 0);
  if (!Number.isSafeInteger(successfulGrossSales)) {
    console.error("The creator's successful live sales total was invalid.");
    return "unavailable";
  }

  return successfulGrossSales + order.amount_paise > salesLimit
    ? "limit-reached"
    : "allowed";
}

export async function POST(request: Request) {
  const environment = getRazorpayOAuthMode();
  if (!isRazorpayCheckoutEnabled(environment)) {
    return jsonResponse({ error: "Checkout is not available." }, 503);
  }

  if (
    !environment ||
    (
      !getRazorpayApplicationConfig("ZERO_FEE", environment) &&
      !getRazorpayApplicationConfig("FOUR_PERCENT", environment)
    )
  ) {
    return jsonResponse({ error: "Razorpay checkout is not configured." }, 503);
  }
  if (!isRazorpayPartnerWebhookFulfillmentEnabled(environment)) {
    return jsonResponse(
      { error: "Razorpay payment notifications are not configured." },
      503,
    );
  }

  if (!isRazorpayPurchaseEmailDeliveryConfigured()) {
    return jsonResponse({ error: "Purchase email delivery is not configured." }, 503);
  }

  const admin = createSupabaseAdminClient();
  const deliveryConfig = getFreeProductDeliveryConfig();
  if (!admin || !deliveryConfig) {
    return jsonResponse({ error: "Checkout is not configured." }, 503);
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Invalid checkout request." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid checkout request." }, 400);
  }

  const productIds = parseProductIds(body);
  const storefrontUsername = body.storefrontUsername;
  const email = normalizeCustomerEmail(body.email);
  const checkoutToken = body.checkoutToken;
  const customerName =
    typeof body.customerName === "string" ? body.customerName.trim() : "";

  if (
    !productIds ||
    typeof storefrontUsername !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,78}[a-z0-9]$/i.test(storefrontUsername) ||
    !email ||
    !isValidCheckoutToken(checkoutToken) ||
    customerName.length < 1 ||
    customerName.length > 120
  ) {
    return jsonResponse({ error: "Invalid checkout details." }, 400);
  }
  const forwardedFor = request.headers.get("x-forwarded-for");
  const clientIp = forwardedFor?.split(",")[0]?.trim() || "unknown";
  let withinRateLimit: boolean;
  try {
    withinRateLimit = await checkFreeProductRateLimit(admin, [
      { key: `razorpay-checkout:${clientIp}`, maxRequests: 20 },
    ]);
  } catch {
    console.error("Razorpay checkout rate limit could not be checked.");
    return jsonResponse({ error: "Checkout is temporarily unavailable." }, 503);
  }
  if (!withinRateLimit) {
    return jsonResponse(
      { error: "Too many checkout attempts. Please try again later." },
      429,
    );
  }

  const { data: rpcResult, error: rpcError } = await admin.rpc(
    "create_razorpay_cart_checkout_order",
    {
      p_storefront_username: storefrontUsername,
      p_product_ids: productIds,
      p_customer_email: email,
      p_customer_name: customerName,
      p_checkout_token_hash: hashCheckoutToken(checkoutToken),
      p_environment: environment,
    },
  );

  if (rpcError) {
    if (rpcError.message.includes("free_cumulative_sales_limit_reached")) {
      return jsonResponse(
        {
          error: "This creator has reached the Free plan sales limit and must change plans before accepting more purchases.",
        },
        409,
      );
    }
    if (rpcError.message.includes("product_not_available")) {
      const unavailableProductIds = (rpcError.details ?? "")
        .split(",")
        .filter((id) => productIds.includes(id));
      return jsonResponse(
        {
          error: productIds.length > 1
            ? "Some products in your cart are no longer available. Review your cart and try again."
            : "This product is no longer available.",
          code: "products_unavailable",
          unavailableProductIds,
        },
        404,
      );
    }
    if (rpcError.message.includes("cart_items_changed")) {
      return jsonResponse(
        {
          error: "Prices or availability changed since checkout started. Review your cart and try again.",
          code: "cart_changed",
        },
        409,
      );
    }
    if (
      rpcError.message.includes("cart_duplicate_products") ||
      rpcError.message.includes("invalid_cart") ||
      rpcError.message.includes("cart_total_too_large")
    ) {
      return jsonResponse({ error: "Your cart could not be checked out. Review it and try again.", code: "cart_invalid" }, 400);
    }
    if (rpcError.message.includes("razorpay_connection_unavailable")) {
      return jsonResponse(
        { error: "The creator's Razorpay connection for this environment is unavailable." },
        409,
      );
    }
    if (rpcError.message.includes("checkout_key_conflict")) {
      return jsonResponse({ error: "This checkout session cannot be reused." }, 409);
    }
    if (
      rpcError.message.includes("checkout_already_paid") ||
      rpcError.message.includes("checkout_order_failed")
    ) {
      return jsonResponse({ error: "This checkout session is no longer available." }, 409);
    }
    console.error("Razorpay checkout order could not be initialized.");
    return jsonResponse({ error: "Unable to start checkout." }, 500);
  }

  const rowValue = Array.isArray(rpcResult) ? rpcResult[0] : rpcResult;
  if (!isCheckoutOrderRow(rowValue)) {
    console.error("Razorpay checkout order RPC returned an invalid result.");
    return jsonResponse({ error: "Unable to start checkout." }, 500);
  }
  const order = rowValue;
  const bundleDiscountPaise = order.bundle_discount_paise ?? 0;
  const bundleOffer = bundleDiscountPaise > 0 && order.bundle_min_quantity && order.bundle_discount_percent
    ? { minQuantity: order.bundle_min_quantity, discountPercent: order.bundle_discount_percent }
    : null;

  if (environment === "live") {
    const salesLimitStatus = await checkCumulativeFreeSalesLimit(admin, order);
    if (salesLimitStatus !== "allowed") {
      if (order.should_create_provider_order && !order.razorpay_order_id) {
        await releaseProviderCreationClaim(admin, order.order_id);
      }
      if (salesLimitStatus === "limit-reached") {
        return jsonResponse(
          {
            error: "This creator has reached the Free plan sales limit and must change plans before accepting more purchases.",
          },
          409,
        );
      }
      return jsonResponse({ error: "Checkout is temporarily unavailable." }, 503);
    }
  }

  const connection = await getRazorpayCheckoutConnection(order.creator_id, environment);
  if (!connection) {
    await releaseProviderCreationClaim(admin, order.order_id);
    return jsonResponse(
      { error: "The creator's Razorpay connection for this environment is unavailable." },
      409,
    );
  }

  let razorpayOrderId = order.razorpay_order_id;
  if (!razorpayOrderId && order.should_create_provider_order) {
    try {
      const created = await razorpayApiRequest<CreatedOrder>(
        connection.accessToken,
        "/v1/orders",
        {
          method: "POST",
          body: JSON.stringify({
            amount: order.amount_paise,
            currency: order.currency,
            receipt: order.order_id,
            notes: {
              cloverloop_order_id: order.order_id,
              cloverloop_order_number: order.order_number,
              cloverloop_creator_id: order.creator_id,
              cloverloop_item_count: String(order.items.length),
              ...(order.items.length === 1 ? { cloverloop_product_id: order.items[0].product_id } : {}),
              ...(bundleDiscountPaise > 0 ? { cloverloop_bundle_discount_paise: String(bundleDiscountPaise) } : {}),
            },
          }),
        },
      );

      if (
        typeof created.id !== "string" ||
        created.amount !== order.amount_paise ||
        created.currency !== order.currency ||
        created.receipt !== order.order_id
      ) {
        console.error(
          "Razorpay order creation returned an unexpected response; the idempotency claim remains locked.",
        );
        return jsonResponse({ error: "Unable to create the Razorpay order." }, 502);
      }

      const { error: saveError } = await admin
        .from("razorpay_checkout_orders")
        .update({
          razorpay_order_id: created.id,
          provider_creation_status: "created",
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.order_id)
        .is("razorpay_order_id", null);

      if (saveError) {
        console.error("Razorpay order could not be linked to the checkout.");
        return jsonResponse(
          { error: "Checkout is being prepared. Please retry in a moment." },
          503,
        );
      }
      razorpayOrderId = created.id;
    } catch (error) {
      if (
        error instanceof RazorpayApiError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        await releaseProviderCreationClaim(admin, order.order_id);
      } else {
        console.error(
          "Razorpay order creation outcome is uncertain; the idempotency claim remains locked.",
        );
      }
      return jsonResponse({ error: "Unable to create the Razorpay order." }, 502);
    }
  }

  if (!razorpayOrderId) {
    return jsonResponse(
      {
        error:
          "Checkout is still being prepared. Please retry shortly; contact support if it persists.",
      },
      409,
    );
  }

  const productName = order.items.length === 1
    ? order.items[0].name
    : `${order.items.length} products from ${order.storefront_name}`;
  return jsonResponse({
    orderId: order.order_id,
    orderNumber: order.order_number,
    razorpayOrderId,
    amount: order.amount_paise,
    subtotal: order.subtotal_paise ?? order.amount_paise,
    bundleDiscount: bundleDiscountPaise,
    bundleOffer,
    currency: order.currency,
    publicKey: connection.publicToken,
    productName,
    productDescription: order.items.map((item) => item.name).join(", ").slice(0, 255),
    items: order.items.map((item) => ({
      productId: item.product_id,
      name: item.name,
      pricePaise: item.unit_price_paise,
      originalPricePaise: item.original_price_paise,
    })),
    storefrontName: order.storefront_name,
    customerEmail: email,
    customerName,
  });
}
