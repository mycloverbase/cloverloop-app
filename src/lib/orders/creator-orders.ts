export const ORDER_PAGE_SIZE = 20;

export const ORDER_STATUSES = ["paid", "pending", "failed", "refunded"] as const;
export type OrderDisplayStatus = (typeof ORDER_STATUSES)[number];

export type CreatorOrderListItem = {
  orderId: string;
  orderNumber: string;
  createdAt: string;
  paidAt: string | null;
  customerName: string | null;
  customerEmail: string;
  amountPaise: number;
  currency: string;
  status: OrderDisplayStatus;
  fulfillmentStatus: string;
  itemCount: number;
  products: { productId: string; name: string; lineTotalPaise: number }[];
};

export type CreatorOrderItem = {
  orderItemId: string;
  productId: string;
  name: string;
  category: string | null;
  originalPricePaise: number | null;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  deliveryStatus: "pending" | "ready" | "blocked";
  downloadCount: number | null;
  maxDownloads: number | null;
  expiresAt: string | null;
  entitlementStatus: string | null;
};

export type CreatorOrderDetail = {
  orderId: string;
  orderNumber: string;
  environment: string;
  createdAt: string;
  paidAt: string | null;
  customerName: string | null;
  customerEmail: string;
  subtotalPaise: number;
  amountPaise: number;
  currency: string;
  status: OrderDisplayStatus;
  orderStatus: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  refundAmountPaise: number | null;
  platformCommissionPaise: number | null;
  emailStatus: string | null;
  emailDeliveredAt: string | null;
  items: CreatorOrderItem[];
  activity: { type: string; createdAt: string }[];
};

export type OrderFilters = {
  search: string;
  status: OrderDisplayStatus | null;
  from: string | null;
  to: string | null;
  page: number;
};

type Row = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function integer(value: unknown): number | null {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isSafeInteger(parsed) ? parsed : null;
}

function status(value: unknown): OrderDisplayStatus {
  return ORDER_STATUSES.includes(value as OrderDisplayStatus) ? value as OrderDisplayStatus : "pending";
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): string | null {
  if (!datePattern.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** Parses the Orders page query string; anything invalid falls back to "no filter". */
export function parseOrderFilters(params: Record<string, string | string[] | undefined>): OrderFilters {
  const statusValue = first(params.status);
  const page = Number(first(params.page));
  return {
    search: first(params.q).slice(0, 120),
    status: ORDER_STATUSES.includes(statusValue as OrderDisplayStatus) ? statusValue as OrderDisplayStatus : null,
    from: validDate(first(params.from)),
    to: validDate(first(params.to)),
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

/** Converts inclusive India-time calendar dates into the RPC's [from, to) timestamp range. */
export function orderDateRange(filters: Pick<OrderFilters, "from" | "to">): { from: string | null; to: string | null } {
  const from = filters.from ? new Date(`${filters.from}T00:00:00+05:30`).toISOString() : null;
  let to: string | null = null;
  if (filters.to) {
    const end = new Date(`${filters.to}T00:00:00+05:30`);
    end.setUTCDate(end.getUTCDate() + 1);
    to = end.toISOString();
  }
  return { from, to };
}

export function orderFiltersQuery(filters: OrderFilters, overrides: Partial<OrderFilters> = {}): string {
  const merged = { ...filters, ...overrides };
  const query = new URLSearchParams();
  if (merged.search) query.set("q", merged.search);
  if (merged.status) query.set("status", merged.status);
  if (merged.from) query.set("from", merged.from);
  if (merged.to) query.set("to", merged.to);
  if (merged.page > 1) query.set("page", String(merged.page));
  const value = query.toString();
  return value ? `?${value}` : "";
}

export function parseOrderListRows(data: unknown): { orders: CreatorOrderListItem[]; total: number } {
  const rows = Array.isArray(data) ? data as Row[] : [];
  const orders = rows.flatMap((row): CreatorOrderListItem[] => {
    const orderId = text(row.order_id);
    const amount = integer(row.amount_paise);
    const createdAt = text(row.created_at);
    if (!orderId || amount === null || !createdAt) return [];
    const products = Array.isArray(row.products) ? row.products as Row[] : [];
    return [{
      orderId,
      orderNumber: text(row.order_number) ?? orderId.slice(0, 8).toUpperCase(),
      createdAt,
      paidAt: text(row.paid_at),
      customerName: text(row.customer_name),
      customerEmail: text(row.customer_email) ?? "",
      amountPaise: amount,
      currency: text(row.currency) ?? "INR",
      status: status(row.display_status),
      fulfillmentStatus: text(row.fulfillment_status) ?? "pending",
      itemCount: integer(row.item_count) ?? products.length,
      products: products.flatMap((product) => {
        const productId = text(product.product_id);
        const name = text(product.name);
        return productId && name
          ? [{ productId, name, lineTotalPaise: integer(product.line_total_paise) ?? 0 }]
          : [];
      }),
    }];
  });
  return { orders, total: rows.length ? integer(rows[0].total_count) ?? orders.length : 0 };
}

export function parseOrderDetailRow(data: unknown): CreatorOrderDetail | null {
  const row = (Array.isArray(data) ? data[0] : data) as Row | undefined;
  if (!row || typeof row !== "object") return null;
  const orderId = text(row.order_id);
  const amount = integer(row.amount_paise);
  const createdAt = text(row.created_at);
  if (!orderId || amount === null || !createdAt) return null;
  const items = (Array.isArray(row.items) ? row.items as Row[] : []).flatMap((item): CreatorOrderItem[] => {
    const orderItemId = text(item.order_item_id);
    const productId = text(item.product_id);
    const name = text(item.name);
    const unit = integer(item.unit_price_paise);
    if (!orderItemId || !productId || !name || unit === null) return [];
    const delivery = text(item.delivery_status);
    return [{
      orderItemId,
      productId,
      name,
      category: text(item.category),
      originalPricePaise: integer(item.original_price_paise),
      unitPricePaise: unit,
      quantity: integer(item.quantity) ?? 1,
      lineTotalPaise: integer(item.line_total_paise) ?? unit,
      deliveryStatus: delivery === "ready" || delivery === "blocked" ? delivery : "pending",
      downloadCount: integer(item.download_count),
      maxDownloads: integer(item.max_downloads),
      expiresAt: text(item.expires_at),
      entitlementStatus: text(item.entitlement_status),
    }];
  });
  const activity = (Array.isArray(row.activity) ? row.activity as Row[] : []).flatMap((entry) => {
    const type = text(entry.type);
    const at = text(entry.created_at);
    return type && at ? [{ type, createdAt: at }] : [];
  });
  return {
    orderId,
    orderNumber: text(row.order_number) ?? orderId.slice(0, 8).toUpperCase(),
    environment: text(row.environment) ?? "live",
    createdAt,
    paidAt: text(row.paid_at),
    customerName: text(row.customer_name),
    customerEmail: text(row.customer_email) ?? "",
    subtotalPaise: integer(row.subtotal_paise) ?? amount,
    amountPaise: amount,
    currency: text(row.currency) ?? "INR",
    status: status(row.display_status),
    orderStatus: text(row.order_status) ?? "created",
    paymentStatus: text(row.payment_status) ?? "pending",
    fulfillmentStatus: text(row.fulfillment_status) ?? "pending",
    razorpayOrderId: text(row.razorpay_order_id),
    razorpayPaymentId: text(row.razorpay_payment_id),
    refundAmountPaise: integer(row.refund_amount_paise),
    platformCommissionPaise: integer(row.platform_commission_amount_paise),
    emailStatus: text(row.email_status),
    emailDeliveredAt: text(row.email_delivered_at),
    items,
    activity,
  };
}

export type ResendOutcome =
  | "sent"
  | "queued"
  | "not_found"
  | "not_paid"
  | "limited"
  | "no_downloads"
  | "suppressed"
  | "busy"
  | "failed";

/** Maps request_my_order_download_links_resend errors (see the cart migration) to page notices. */
export function resendOutcomeFromError(error: { code?: string | null; message?: string | null }): ResendOutcome {
  switch (error.code) {
    case "ORNFD":
    case "42501":
      return "not_found";
    case "ORNPD":
      return "not_paid";
    case "ORLIM":
      return "limited";
    case "ORNDL":
      return "no_downloads";
    case "ORSUP":
      return "suppressed";
    case "ORBSY":
      return "busy";
    default:
      return "failed";
  }
}

export const RESEND_MESSAGES: Record<ResendOutcome, { tone: "success" | "error"; text: string }> = {
  sent: { tone: "success", text: "Download links sent again to the buyer." },
  queued: { tone: "success", text: "Download links are queued and will be emailed to the buyer shortly." },
  not_found: { tone: "error", text: "This order could not be found." },
  not_paid: { tone: "error", text: "Download links can only be resent for paid orders that are ready for delivery." },
  limited: { tone: "error", text: "Download links were already resent 3 times in the last 24 hours. Try again later." },
  no_downloads: {
    tone: "error",
    text: "There are no downloads left to send: every link has expired or reached its download limit.",
  },
  suppressed: {
    tone: "error",
    text: "The buyer's email provider rejected earlier messages, so CloverLoop can't email this address. Contact the buyer directly.",
  },
  busy: { tone: "error", text: "An email for this order is being sent right now. Try again in a minute." },
  failed: { tone: "error", text: "Download links could not be resent. Please try again." },
};

export type ItemDeliveryState = { label: string; tone: "ok" | "muted" | "warning" };

export const RESEND_LIMIT_PER_DAY = 3;

function itemDeliveryState(item: CreatorOrderItem, now: number): ItemDeliveryState {
  if (item.deliveryStatus === "blocked") return { label: "Not delivered: product unavailable", tone: "warning" };
  if (item.deliveryStatus === "pending" || item.downloadCount === null || item.maxDownloads === null) {
    return { label: "Awaiting payment", tone: "muted" };
  }
  if (item.entitlementStatus && item.entitlementStatus !== "active") return { label: "Access revoked", tone: "warning" };
  if (item.downloadCount >= item.maxDownloads) return { label: "Download limit reached", tone: "muted" };
  if (item.expiresAt && new Date(item.expiresAt).getTime() <= now) return { label: "Link expired", tone: "muted" };
  return { label: "Available", tone: "ok" };
}

/** Per-product delivery state and whether the creator may resend the download email right now. */
export function describeOrderDelivery(order: CreatorOrderDetail, now = Date.now()) {
  const items = new Map(order.items.map((item) => [item.orderItemId, itemDeliveryState(item, now)]));
  const recentResends = order.activity.filter(
    (entry) => entry.type === "download_links_resent" &&
      now - new Date(entry.createdAt).getTime() < 24 * 60 * 60 * 1000,
  ).length;
  const eligible =
    order.orderStatus === "paid" &&
    order.fulfillmentStatus === "ready" &&
    order.status !== "refunded" &&
    [...items.values()].some((state) => state.tone === "ok");
  return { items, recentResends, canResend: eligible, resendLimitReached: recentResends >= RESEND_LIMIT_PER_DAY };
}
