// Admin management pages: filter parsing, query strings and response parsing.
import { orderDateRange } from "@/lib/orders/creator-orders";

type Params = Record<string, string | string[] | undefined>;

export const ADMIN_PAGE_SIZE = 25;
const MAX_PAGE = 10_000;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function validDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

function page(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? Math.min(parsed, MAX_PAGE) : 1;
}

function oneOf<T extends string>(value: string, allowed: readonly T[]): T | null {
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function queryString(entries: Record<string, string | number | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value === null || value === undefined || value === "" || (key === "page" && value === 1)) continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** "Last 28 days" exactly as the overview cards count it (a rolling window ending now). */
export function rollingWindow(now = Date.now()): { from: string; to: string } {
  return { from: new Date(now - 28 * 86_400_000).toISOString(), to: new Date(now).toISOString() };
}

// ---------------------------------------------------------------------------
// Order book
// ---------------------------------------------------------------------------

export const ORDER_STATUSES = ["paid", "pending", "failed"] as const;
export const ORDER_SORTS = ["newest", "oldest", "amount_desc", "amount_asc"] as const;

export type AdminOrderFilters = {
  search: string;
  status: (typeof ORDER_STATUSES)[number] | null;
  from: string | null;
  to: string | null;
  /** Rolling 28-day window used by the overview cards. Overrides from/to. */
  period: "28d" | null;
  /** "sales" counts by payment date, matching the Total gross sales card. */
  view: "orders" | "sales";
  environment: "live" | "test";
  sort: (typeof ORDER_SORTS)[number];
  page: number;
};

export function parseAdminOrderFilters(params: Params): AdminOrderFilters {
  const view = first(params.view) === "sales" ? "sales" : "orders";
  return {
    search: first(params.q).slice(0, 120),
    status: oneOf(first(params.status), ORDER_STATUSES) ?? (view === "sales" ? "paid" : null),
    from: validDate(first(params.from)),
    to: validDate(first(params.to)),
    period: first(params.period) === "28d" ? "28d" : null,
    view,
    environment: first(params.env) === "test" ? "test" : "live",
    sort: oneOf(first(params.sort), ORDER_SORTS) ?? "newest",
    page: page(first(params.page)),
  };
}

export function adminOrderQuery(filters: AdminOrderFilters, overrides: Partial<AdminOrderFilters> = {}): string {
  const next = { ...filters, ...overrides };
  return queryString({
    q: next.search,
    status: next.view === "sales" && next.status === "paid" ? null : next.status,
    from: next.period ? null : next.from,
    to: next.period ? null : next.to,
    period: next.period,
    view: next.view === "sales" ? "sales" : null,
    env: next.environment === "test" ? "test" : null,
    sort: next.sort === "newest" ? null : next.sort,
    page: next.page,
  });
}

export function adminOrderRpcArgs(filters: AdminOrderFilters, now = Date.now()) {
  const range = filters.period ? rollingWindow(now) : orderDateRange(filters);
  return {
    p_search: filters.search || null,
    p_status: filters.status,
    p_from: range.from,
    p_to: range.to,
    p_date_field: filters.view === "sales" ? "paid" : "created",
    p_environment: filters.environment,
    p_sort: filters.sort,
    p_limit: ADMIN_PAGE_SIZE,
    p_offset: (filters.page - 1) * ADMIN_PAGE_SIZE,
  };
}

export type AdminOrderRow = {
  id: string;
  orderNumber: string;
  creatorId: string;
  creatorName: string;
  storefrontUsername: string | null;
  customerName: string;
  customerEmail: string;
  products: string[];
  amountPaise: number;
  orderStatus: "paid" | "pending" | "failed";
  paymentStatus: string;
  razorpayPaymentId: string | null;
  createdAt: string;
  paidAt: string | null;
};

export type AdminOrderBook = {
  total: number;
  summary: {
    paidOrders: number;
    pendingOrders: number;
    failedOrders: number;
    grossSalesPaise: number;
    platformCommissionPaise: number;
  };
  orders: AdminOrderRow[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export function parseAdminOrderBook(value: unknown): AdminOrderBook {
  const data = isRecord(value) ? value : {};
  const summary = isRecord(data.summary) ? data.summary : {};
  const orders = Array.isArray(data.orders) ? data.orders : [];
  return {
    total: num(data.total),
    summary: {
      paidOrders: num(summary.paid_orders),
      pendingOrders: num(summary.pending_orders),
      failedOrders: num(summary.failed_orders),
      grossSalesPaise: num(summary.gross_sales_paise),
      platformCommissionPaise: num(summary.platform_commission_paise),
    },
    orders: orders.filter(isRecord).flatMap((row) => {
      const status = oneOf(text(row.order_status), ORDER_STATUSES);
      if (typeof row.id !== "string" || !status) return [];
      return [{
        id: row.id,
        orderNumber: text(row.order_number) || row.id.slice(0, 8).toUpperCase(),
        creatorId: text(row.creator_id),
        creatorName: text(row.creator_name) || "Creator",
        storefrontUsername: nullableText(row.storefront_username),
        customerName: text(row.customer_name),
        customerEmail: text(row.customer_email),
        products: Array.isArray(row.products) ? row.products.filter((p): p is string => typeof p === "string") : [],
        amountPaise: num(row.amount_paise),
        orderStatus: status,
        paymentStatus: text(row.payment_status),
        razorpayPaymentId: nullableText(row.razorpay_payment_id),
        createdAt: text(row.created_at),
        paidAt: nullableText(row.paid_at),
      }];
    }),
  };
}

// ---------------------------------------------------------------------------
// Storefronts
// ---------------------------------------------------------------------------

export const STOREFRONT_STATUSES = ["published", "draft", "unpublished", "deletion_pending"] as const;
export const STOREFRONT_SORTS = ["published_desc", "published_asc", "signup_desc", "name_asc", "products_desc"] as const;

export type AdminStorefrontFilters = {
  search: string;
  status: (typeof STOREFRONT_STATUSES)[number] | "all";
  sort: (typeof STOREFRONT_SORTS)[number];
  page: number;
};

export function parseAdminStorefrontFilters(params: Params): AdminStorefrontFilters {
  const status = first(params.status);
  return {
    search: first(params.q).slice(0, 120),
    status: status === "all" ? "all" : oneOf(status, STOREFRONT_STATUSES) ?? "published",
    sort: oneOf(first(params.sort), STOREFRONT_SORTS) ?? "published_desc",
    page: page(first(params.page)),
  };
}

export function adminStorefrontQuery(filters: AdminStorefrontFilters, overrides: Partial<AdminStorefrontFilters> = {}): string {
  const next = { ...filters, ...overrides };
  return queryString({
    q: next.search,
    status: next.status === "published" ? null : next.status,
    sort: next.sort === "published_desc" ? null : next.sort,
    page: next.page,
  });
}

export type AdminStorefrontRow = {
  id: string;
  userId: string;
  username: string;
  storeName: string;
  creatorName: string;
  status: string;
  publishedAt: string | null;
  firstPublishedAt: string | null;
  signupAt: string;
  productCount: number;
  adminLocked: boolean;
};

export function parseAdminStorefronts(value: unknown): { total: number; storefronts: AdminStorefrontRow[] } {
  const data = isRecord(value) ? value : {};
  const rows = Array.isArray(data.storefronts) ? data.storefronts : [];
  return {
    total: num(data.total),
    storefronts: rows.filter(isRecord).flatMap((row) => typeof row.id !== "string" || typeof row.username !== "string" ? [] : [{
      id: row.id,
      userId: text(row.user_id),
      username: row.username,
      storeName: text(row.store_name),
      creatorName: text(row.creator_name) || text(row.store_name),
      status: text(row.status),
      publishedAt: nullableText(row.published_at),
      firstPublishedAt: nullableText(row.first_published_at),
      signupAt: text(row.signup_at),
      productCount: num(row.product_count),
      adminLocked: typeof row.admin_unpublished_at === "string",
    }]),
  };
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export const USER_STOREFRONT_STATUSES = ["none", "draft", "published", "unpublished", "deletion_pending"] as const;
export const USER_SORTS = ["newest", "oldest", "name_asc", "email_asc"] as const;
export const PLAN_KEY_PATTERN = /^[a-z_]{1,40}$/;

export type AdminUserFilters = {
  search: string;
  plan: string | null;
  storefront: (typeof USER_STOREFRONT_STATUSES)[number] | null;
  from: string | null;
  to: string | null;
  period: "28d" | null;
  sort: (typeof USER_SORTS)[number];
  page: number;
};

export function parseAdminUserFilters(params: Params): AdminUserFilters {
  const plan = first(params.plan);
  return {
    search: first(params.q).slice(0, 120),
    plan: PLAN_KEY_PATTERN.test(plan) ? plan : null,
    storefront: oneOf(first(params.storefront), USER_STOREFRONT_STATUSES),
    from: validDate(first(params.from)),
    to: validDate(first(params.to)),
    period: first(params.period) === "28d" ? "28d" : null,
    sort: oneOf(first(params.sort), USER_SORTS) ?? "newest",
    page: page(first(params.page)),
  };
}

export function adminUserQuery(filters: AdminUserFilters, overrides: Partial<AdminUserFilters> = {}): string {
  const next = { ...filters, ...overrides };
  return queryString({
    q: next.search,
    plan: next.plan,
    storefront: next.storefront,
    from: next.period ? null : next.from,
    to: next.period ? null : next.to,
    period: next.period,
    sort: next.sort === "newest" ? null : next.sort,
    page: next.page,
  });
}

export function adminUserRpcArgs(filters: AdminUserFilters, now = Date.now()) {
  const range = filters.period ? rollingWindow(now) : orderDateRange(filters);
  return {
    p_search: filters.search || null,
    p_plan: filters.plan,
    p_storefront_status: filters.storefront,
    p_from: range.from,
    p_to: range.to,
    p_sort: filters.sort,
    p_limit: ADMIN_PAGE_SIZE,
    p_offset: (filters.page - 1) * ADMIN_PAGE_SIZE,
  };
}

export type AdminUserRow = {
  id: string;
  email: string;
  name: string;
  username: string | null;
  createdAt: string;
  planKey: string;
  founderStatus: "active" | "expired" | null;
  platformFeePercentage: number;
  storefrontStatus: string;
  productCount: number;
  accountStatus: "active" | "deactivated";
  isAdmin: boolean;
};

export function parseAdminUsers(value: unknown): { total: number; plans: string[]; users: AdminUserRow[] } {
  const data = isRecord(value) ? value : {};
  const rows = Array.isArray(data.users) ? data.users : [];
  return {
    total: num(data.total),
    plans: Array.isArray(data.plans) ? data.plans.filter((p): p is string => typeof p === "string" && PLAN_KEY_PATTERN.test(p)).sort() : [],
    users: rows.filter(isRecord).flatMap((row) => typeof row.id !== "string" ? [] : [{
      id: row.id,
      email: text(row.email),
      name: text(row.name),
      username: nullableText(row.username),
      createdAt: text(row.created_at),
      planKey: text(row.plan_key) || "free",
      founderStatus: row.founder_status === "active" || row.founder_status === "expired" ? row.founder_status : null,
      platformFeePercentage: num(row.platform_fee_percentage),
      storefrontStatus: text(row.storefront_status) || "none",
      productCount: num(row.product_count),
      accountStatus: row.account_status === "deactivated" ? "deactivated" : "active",
      isAdmin: row.is_admin === true,
    }]),
  };
}

export const PLAN_LABELS: Record<string, string> = {
  free: "Free",
  creator: "Creator",
  pro_creator: "Pro Creator",
  founding_creator: "Founding Creator",
};

export function planLabel(planKey: string): string {
  return PLAN_LABELS[planKey] ?? planKey.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export const STOREFRONT_STATUS_LABELS: Record<string, string> = {
  none: "No storefront",
  draft: "Draft",
  published: "Published",
  unpublished: "Unpublished",
  deletion_pending: "Deletion pending",
};

// ---------------------------------------------------------------------------
// Auto DM waitlist
// ---------------------------------------------------------------------------

export const WAITLIST_STATUSES = ["waiting", "invited", "declined"] as const;

export type AdminWaitlistFilters = { search: string; status: (typeof WAITLIST_STATUSES)[number] | null; page: number };

export function parseAdminWaitlistFilters(params: Params): AdminWaitlistFilters {
  return {
    search: first(params.q).slice(0, 120),
    status: oneOf(first(params.status), WAITLIST_STATUSES),
    page: page(first(params.page)),
  };
}

export function adminWaitlistQuery(filters: AdminWaitlistFilters, overrides: Partial<AdminWaitlistFilters> = {}): string {
  const next = { ...filters, ...overrides };
  return queryString({ q: next.search, status: next.status, page: next.page });
}

export type AdminWaitlistRow = {
  id: string;
  creatorId: string;
  creatorName: string;
  email: string;
  instagramUsername: string;
  useCase: string | null;
  status: (typeof WAITLIST_STATUSES)[number];
  createdAt: string;
  planKey: string;
  foundingCreator: boolean;
};

export function parseAdminWaitlist(value: unknown): { total: number; entries: AdminWaitlistRow[] } {
  const data = isRecord(value) ? value : {};
  const rows = Array.isArray(data.entries) ? data.entries : [];
  return {
    total: num(data.total),
    entries: rows.filter(isRecord).flatMap((row) => {
      const status = oneOf(text(row.status), WAITLIST_STATUSES);
      if (typeof row.id !== "string" || !status) return [];
      return [{
        id: row.id,
        creatorId: text(row.creator_id),
        creatorName: text(row.creator_name),
        email: text(row.email),
        instagramUsername: text(row.instagram_username),
        useCase: nullableText(row.use_case),
        status,
        createdAt: text(row.created_at),
        planKey: text(row.plan_key) || "free",
        foundingCreator: row.founder_status === "active",
      }];
    }),
  };
}

// ---------------------------------------------------------------------------
// Shared formatting
// ---------------------------------------------------------------------------

export function adminMoney(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

export function adminDate(value: string | null, withTime = false): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
    timeZone: "Asia/Kolkata",
  });
}

export function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE));
}
