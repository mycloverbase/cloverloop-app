export const GIFTS_PAGE_SIZE = 20;

export type GiftStatusFilter = "paid" | "unpaid" | "all";

export type GiftFilters = { status: GiftStatusFilter; from: string | null; to: string | null; page: number };

export type GiftRow = {
  id: string;
  createdAt: string;
  paidAt: string | null;
  sender: string | null;
  senderEmail: string | null;
  isAnonymous: boolean;
  amountPaise: number;
  currency: string;
  message: string | null;
  status: "paid" | "unpaid";
  paymentId: string | null;
};

export type GiftsView = {
  summary: { paidCount: number; grossPaise: number; commissionPaise: number; checkoutCount: number };
  total: number;
  gifts: GiftRow[];
};

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const num = (value: unknown) => {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0;
};
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
};

export function parseGiftFilters(params: Record<string, string | string[] | undefined>): GiftFilters {
  const status = first(params.status);
  const page = Number(first(params.page));
  return {
    status: status === "unpaid" || status === "all" ? status : "paid",
    from: validDate(first(params.from)),
    to: validDate(first(params.to)),
    page: Number.isSafeInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

/** Inclusive India-time dates to the [from, to) range used by get_my_cheers. */
export function giftDateRange(filters: Pick<GiftFilters, "from" | "to">) {
  const from = filters.from ? new Date(`${filters.from}T00:00:00+05:30`).toISOString() : null;
  let to: string | null = null;
  if (filters.to) {
    const end = new Date(`${filters.to}T00:00:00+05:30`);
    end.setUTCDate(end.getUTCDate() + 1);
    to = end.toISOString();
  }
  return { from, to };
}

export function giftFiltersQuery(filters: GiftFilters, overrides: Partial<GiftFilters> = {}) {
  const merged = { ...filters, ...overrides };
  const query = new URLSearchParams();
  if (merged.status !== "paid") query.set("status", merged.status);
  if (merged.from) query.set("from", merged.from);
  if (merged.to) query.set("to", merged.to);
  if (merged.page > 1) query.set("page", String(merged.page));
  const value = query.toString();
  return value ? `?${value}` : "";
}

export function parseGiftsView(data: unknown): GiftsView {
  const row = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as Row;
  const summary = (row.summary && typeof row.summary === "object" ? row.summary : {}) as Row;
  const gifts = (Array.isArray(row.gifts) ? row.gifts as Row[] : []).flatMap((gift): GiftRow[] => {
    const id = text(gift.id);
    const createdAt = text(gift.created_at);
    if (!id || !createdAt || typeof gift.amount_paise !== "number") return [];
    return [{
      id,
      createdAt,
      paidAt: text(gift.paid_at),
      sender: gift.is_anonymous === true ? null : text(gift.sender),
      senderEmail: gift.is_anonymous === true ? null : text(gift.sender_email),
      isAnonymous: gift.is_anonymous === true,
      amountPaise: gift.amount_paise,
      currency: text(gift.currency) ?? "INR",
      message: text(gift.message),
      status: gift.status === "paid" ? "paid" : "unpaid",
      paymentId: text(gift.payment_id),
    }];
  });
  return {
    summary: {
      paidCount: num(summary.paid_count),
      grossPaise: num(summary.gross_paise),
      commissionPaise: num(summary.commission_paise),
      checkoutCount: num(summary.checkout_count),
    },
    total: num(row.total),
    gifts,
  };
}

/** Display name for a gift's sender in the creator's history. */
export function giftSenderLabel(gift: Pick<GiftRow, "isAnonymous" | "sender">) {
  return gift.isAnonymous ? "Anonymous" : gift.sender ?? "A supporter";
}
