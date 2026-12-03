import { describe, expect, it } from "vitest";
import {
  adminOrderQuery,
  adminOrderRpcArgs,
  adminUserRpcArgs,
  parseAdminOrderBook,
  parseAdminOrderFilters,
  parseAdminStorefrontFilters,
  parseAdminUserFilters,
  parseAdminUsers,
  planLabel,
  rollingWindow,
} from "@/lib/admin/management";

describe("admin order book filters", () => {
  it("defaults to every live order, newest first", () => {
    const filters = parseAdminOrderFilters({});
    expect(filters).toEqual(expect.objectContaining({ status: null, environment: "live", sort: "newest", view: "orders", page: 1 }));
    expect(adminOrderRpcArgs(filters)).toEqual(expect.objectContaining({ p_date_field: "created", p_from: null, p_to: null, p_offset: 0 }));
  });

  it("the gross sales view counts paid orders by payment date, like the overview card", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const filters = parseAdminOrderFilters({ view: "sales", period: "28d" });
    expect(filters.status).toBe("paid");
    const args = adminOrderRpcArgs(filters, now);
    expect(args.p_date_field).toBe("paid");
    expect(args.p_status).toBe("paid");
    expect(args).toEqual(expect.objectContaining({ p_from: rollingWindow(now).from, p_to: rollingWindow(now).to }));
    expect(rollingWindow(now)).toEqual({ from: "2026-11-02T12:00:00.000Z", to: "2026-11-30T12:00:00.000Z" });
  });

  it("ignores invalid input and keeps the query string short", () => {
    const filters = parseAdminOrderFilters({ status: "refunded", sort: "drop table", from: "2026-02-31", page: "-3", env: "test", q: "  brush  " });
    expect(filters).toEqual(expect.objectContaining({ status: null, sort: "newest", from: null, page: 1, environment: "test", search: "brush" }));
    expect(adminOrderQuery(filters, { page: 2 })).toBe("?q=brush&env=test&page=2");
    expect(adminOrderQuery(parseAdminOrderFilters({ view: "sales" }))).toBe("?view=sales");
  });

  it("parses the order book response", () => {
    const book = parseAdminOrderBook({
      total: 1,
      summary: { paid_orders: 1, pending_orders: 2, failed_orders: 0, gross_sales_paise: 54900, platform_commission_paise: 2196 },
      orders: [{ id: "o1", order_number: "CL-100001", order_status: "paid", amount_paise: 54900, products: ["Brush pack"], customer_email: "b@example.com" }, { id: 5 }],
    });
    expect(book.orders).toHaveLength(1);
    expect(book.orders[0]).toEqual(expect.objectContaining({ orderNumber: "CL-100001", products: ["Brush pack"], amountPaise: 54900 }));
    expect(book.summary.grossSalesPaise - book.summary.platformCommissionPaise).toBe(52704);
  });
});

describe("admin users and storefronts", () => {
  it("lists users newest first by default and passes filters through", () => {
    const filters = parseAdminUserFilters({ q: "priya", plan: "pro_creator", storefront: "none", from: "2026-11-01" });
    const args = adminUserRpcArgs(filters);
    expect(args).toEqual(expect.objectContaining({ p_search: "priya", p_plan: "pro_creator", p_storefront_status: "none", p_sort: "newest" }));
    expect(args.p_from).toBe("2026-10-31T18:30:00.000Z");
    expect(parseAdminUserFilters({ plan: "founding_creator" }).plan).toBe("founding_creator");
    expect(parseAdminUserFilters({ plan: "x'; drop" }).plan).toBeNull();
  });

  it("shows published storefronts unless another status is chosen", () => {
    expect(parseAdminStorefrontFilters({}).status).toBe("published");
    expect(parseAdminStorefrontFilters({ status: "all" }).status).toBe("all");
    expect(parseAdminStorefrontFilters({ status: "weird" }).status).toBe("published");
  });

  it("parses users safely", () => {
    const list = parseAdminUsers({
      total: 2,
      plans: ["free", "pro_creator", "founding_creator", "bad plan"],
      users: [
        { id: "u1", email: "a@example.com", account_status: "deactivated", plan_key: "pro_creator" },
        { id: "u2", plan_key: "founding_creator", founder_status: "active", platform_fee_percentage: 0 },
      ],
    });
    expect(list.plans).toEqual(["founding_creator", "free", "pro_creator"]);
    expect(list.users[0]).toEqual(expect.objectContaining({ accountStatus: "deactivated", storefrontStatus: "none", productCount: 0 }));
    expect(list.users[1]).toEqual(expect.objectContaining({ planKey: "founding_creator", founderStatus: "active", platformFeePercentage: 0 }));
    expect(planLabel("pro_creator")).toBe("Pro Creator");
    expect(planLabel("founding_creator")).toBe("Founding Creator");
    expect(planLabel("some_new_plan")).toBe("Some new plan");
  });
});
