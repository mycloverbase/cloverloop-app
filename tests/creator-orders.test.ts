import { describe, expect, it } from "vitest";
import {
  describeOrderDelivery,
  orderDateRange,
  orderFiltersQuery,
  parseOrderDetailRow,
  parseOrderFilters,
  parseOrderListRows,
  resendOutcomeFromError,
} from "@/lib/orders/creator-orders";

const orderId = "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const now = new Date("2026-11-29T12:00:00Z").getTime();

function detail(overrides: Record<string, unknown> = {}, itemOverrides: Record<string, unknown> = {}) {
  return parseOrderDetailRow([{
    order_id: orderId,
    order_number: "CL-100042",
    environment: "live",
    created_at: "2026-11-28T10:00:00Z",
    paid_at: "2026-11-28T10:01:00Z",
    customer_name: "Buyer",
    customer_email: "buyer@example.com",
    subtotal_paise: 49800,
    amount_paise: 49800,
    currency: "INR",
    display_status: "paid",
    order_status: "paid",
    payment_status: "captured",
    fulfillment_status: "ready",
    razorpay_order_id: "order_1",
    razorpay_payment_id: "pay_1",
    refund_amount_paise: null,
    platform_commission_amount_paise: 1992,
    email_status: "delivered",
    email_delivered_at: "2026-11-28T10:02:00Z",
    items: [{
      order_item_id: "item-1",
      product_id: "product-1",
      name: "Guide",
      category: "Guides",
      original_price_paise: 49900,
      unit_price_paise: 29900,
      quantity: 1,
      line_total_paise: 29900,
      delivery_status: "ready",
      download_count: 1,
      max_downloads: 3,
      expires_at: "2026-12-05T10:00:00Z",
      entitlement_status: "active",
      ...itemOverrides,
    }],
    activity: [],
    ...overrides,
  }])!;
}

describe("order filters", () => {
  it("keeps valid filters and drops anything malformed", () => {
    expect(parseOrderFilters({ q: "  CL-1001 ", status: "paid", from: "2026-11-01", to: "2026-11-30", page: "3" }))
      .toEqual({ search: "CL-1001", status: "paid", from: "2026-11-01", to: "2026-11-30", page: 3 });
    expect(parseOrderFilters({ status: "shipped", from: "2026-02-30", to: "yesterday", page: "-1" }))
      .toEqual({ search: "", status: null, from: null, to: null, page: 1 });
  });

  it("treats the date range as inclusive India-time calendar days", () => {
    expect(orderDateRange({ from: "2026-11-01", to: "2026-11-30" })).toEqual({
      from: "2026-10-31T18:30:00.000Z",
      to: "2026-11-30T18:30:00.000Z",
    });
  });

  it("preserves filters in pagination links", () => {
    const filters = parseOrderFilters({ q: "guide", status: "paid" });
    expect(orderFiltersQuery(filters, { page: 2 })).toBe("?q=guide&status=paid&page=2");
    expect(orderFiltersQuery(parseOrderFilters({}))).toBe("");
  });
});

describe("order rows", () => {
  it("parses list rows and the total count", () => {
    const { orders, total } = parseOrderListRows([{
      order_id: orderId,
      order_number: "CL-100042",
      created_at: "2026-11-28T10:00:00Z",
      paid_at: null,
      customer_name: null,
      customer_email: "buyer@example.com",
      amount_paise: 49800,
      currency: "INR",
      display_status: "unknown",
      fulfillment_status: "ready",
      item_count: 2,
      products: [{ product_id: "p1", name: "Guide", line_total_paise: 29900 }, { name: "missing id" }],
      total_count: "57",
    }]);
    expect(total).toBe(57);
    expect(orders[0]).toMatchObject({ orderNumber: "CL-100042", status: "pending", itemCount: 2 });
    expect(orders[0].products).toEqual([{ productId: "p1", name: "Guide", lineTotalPaise: 29900 }]);
  });

  it("returns nothing for missing orders", () => {
    expect(parseOrderDetailRow([])).toBeNull();
    expect(parseOrderListRows(null)).toEqual({ orders: [], total: 0 });
  });
});

describe("order delivery and resending", () => {
  it("allows resending while a download is still available", () => {
    const summary = describeOrderDelivery(detail(), now);
    expect(summary.canResend).toBe(true);
    expect(summary.items.get("item-1")).toEqual({ label: "Available", tone: "ok" });
  });

  it("does not offer a resend when every link is exhausted, expired or refunded", () => {
    expect(describeOrderDelivery(detail({}, { download_count: 3 }), now).canResend).toBe(false);
    expect(describeOrderDelivery(detail({}, { expires_at: "2026-11-20T00:00:00Z" }), now).items.get("item-1")?.label)
      .toBe("Link expired");
    expect(describeOrderDelivery(detail({ display_status: "refunded" }), now).canResend).toBe(false);
    expect(describeOrderDelivery(detail({ order_status: "created", fulfillment_status: "pending" }), now).canResend)
      .toBe(false);
  });

  it("counts resends in the last 24 hours against the limit", () => {
    const activity = [
      { type: "download_links_resent", created_at: "2026-11-29T11:00:00Z" },
      { type: "download_links_resent", created_at: "2026-11-29T10:00:00Z" },
      { type: "download_links_resent", created_at: "2026-11-29T09:00:00Z" },
      { type: "download_links_resent", created_at: "2026-11-27T09:00:00Z" },
    ];
    const summary = describeOrderDelivery(detail({ activity }), now);
    expect(summary.recentResends).toBe(3);
    expect(summary.resendLimitReached).toBe(true);
  });

  it("maps database errors to buyer-safe notices", () => {
    expect(resendOutcomeFromError({ code: "ORLIM" })).toBe("limited");
    expect(resendOutcomeFromError({ code: "ORNDL" })).toBe("no_downloads");
    expect(resendOutcomeFromError({ code: "ORSUP" })).toBe("suppressed");
    expect(resendOutcomeFromError({ code: "ORBSY" })).toBe("busy");
    expect(resendOutcomeFromError({ code: "ORNPD" })).toBe("not_paid");
    expect(resendOutcomeFromError({ code: "ORNFD" })).toBe("not_found");
    expect(resendOutcomeFromError({ code: "42501" })).toBe("not_found");
    expect(resendOutcomeFromError({ code: "08006" })).toBe("failed");
  });
});
