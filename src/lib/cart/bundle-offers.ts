// Bundle offers: "Buy X products, get Y% off". Used by the browser (cart, storefront banner,
// dashboard editor) and the server. The authoritative discount is calculated by the database
// function public.bundle_offer_for_cart; the rounding here must stay identical to it:
//   discount = greatest(least(floor(subtotal * pct / 100), subtotal - 100), 0)

import type { CartItem } from "@/lib/cart/cart";

export type BundleOfferTier = { minQuantity: number; discountPercent: number };

export const BUNDLE_OFFER_MAX_TIERS = 5;
export const BUNDLE_OFFER_MIN_QUANTITY = 2;
export const BUNDLE_OFFER_MAX_QUANTITY = 20;
export const BUNDLE_OFFER_MIN_PERCENT = 1;
export const BUNDLE_OFFER_MAX_PERCENT = 90;
/** Razorpay's minimum charge. */
export const MIN_ORDER_PAISE = 100;

function isIntegerBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isValidTier(tier: BundleOfferTier): boolean {
  return (
    isIntegerBetween(tier.minQuantity, BUNDLE_OFFER_MIN_QUANTITY, BUNDLE_OFFER_MAX_QUANTITY) &&
    isIntegerBetween(tier.discountPercent, BUNDLE_OFFER_MIN_PERCENT, BUNDLE_OFFER_MAX_PERCENT)
  );
}

/**
 * Valid tiers only, sorted by quantity, keeping the first of any duplicate quantity and dropping
 * tiers whose discount doesn't increase. Safe for untrusted input.
 */
export function normalizeBundleOfferTiers(tiers: readonly BundleOfferTier[]): BundleOfferTier[] {
  const seen = new Set<number>();
  const sorted = tiers
    .filter(isValidTier)
    .filter((tier) => (seen.has(tier.minQuantity) ? false : (seen.add(tier.minQuantity), true)))
    .sort((a, b) => a.minQuantity - b.minQuantity);
  const result: BundleOfferTier[] = [];
  for (const tier of sorted) {
    if (result.length && tier.discountPercent <= result[result.length - 1].discountPercent) continue;
    result.push({ minQuantity: tier.minQuantity, discountPercent: tier.discountPercent });
  }
  return result.slice(0, BUNDLE_OFFER_MAX_TIERS);
}

/** Rows from published_storefront_bundle_offers (or storefront_bundle_offers). */
export function bundleOfferTiersFromRows(rows: unknown): BundleOfferTier[] {
  if (!Array.isArray(rows)) return [];
  return normalizeBundleOfferTiers(
    rows.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const record = row as Record<string, unknown>;
      const minQuantity = Number(record.min_quantity);
      const discountPercent = Number(record.discount_percent);
      return Number.isFinite(minQuantity) && Number.isFinite(discountPercent) ? [{ minQuantity, discountPercent }] : [];
    }),
  );
}

/** The single best tier the cart qualifies for (tiers never stack). */
export function bestBundleOffer(tiers: readonly BundleOfferTier[], itemCount: number): BundleOfferTier | null {
  let best: BundleOfferTier | null = null;
  for (const tier of normalizeBundleOfferTiers(tiers)) {
    if (tier.minQuantity <= itemCount) best = tier;
  }
  return best;
}

/** The next tier the cart could reach by adding products. */
export function nextBundleOffer(tiers: readonly BundleOfferTier[], itemCount: number): BundleOfferTier | null {
  return normalizeBundleOfferTiers(tiers).find((tier) => tier.minQuantity > itemCount) ?? null;
}

/** Mirrors public.bundle_offer_for_cart: floored to the paisa, never leaving less than ₹1. */
export function bundleDiscountPaise(subtotalPaise: number, discountPercent: number): number {
  if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise <= 0) return 0;
  const raw = Math.floor((subtotalPaise * discountPercent) / 100);
  return Math.max(Math.min(raw, subtotalPaise - MIN_ORDER_PAISE), 0);
}

export function bundleOfferLabel(tier: BundleOfferTier): string {
  return `Buy ${tier.minQuantity}, get ${tier.discountPercent}% off`;
}

export type CartTotalsWithBundle = {
  itemCount: number;
  subtotalPaise: number;
  bundleOffer: BundleOfferTier | null;
  bundleDiscountPaise: number;
  totalPaise: number;
  /** Original-price savings plus the bundle discount. */
  savingsPaise: number;
  nextOffer: BundleOfferTier | null;
};

export function cartTotalsWithBundle(
  items: readonly Pick<CartItem, "pricePaise" | "compareAtPricePaise">[],
  tiers: readonly BundleOfferTier[],
): CartTotalsWithBundle {
  const subtotalPaise = items.reduce((total, item) => total + item.pricePaise, 0);
  const originalPaise = items.reduce(
    (total, item) => total + Math.max(item.pricePaise, item.compareAtPricePaise ?? item.pricePaise),
    0,
  );
  const offer = bestBundleOffer(tiers, items.length);
  const discount = offer ? bundleDiscountPaise(subtotalPaise, offer.discountPercent) : 0;
  return {
    itemCount: items.length,
    subtotalPaise,
    // A tier that rounds to no discount isn't shown as applied (the database doesn't record it).
    bundleOffer: discount > 0 ? offer : null,
    bundleDiscountPaise: discount,
    totalPaise: subtotalPaise - discount,
    savingsPaise: originalPaise - subtotalPaise + discount,
    nextOffer: nextBundleOffer(tiers, items.length),
  };
}

export type BundleOfferTierErrors = { minQuantity?: string; discountPercent?: string };

/**
 * Validation for the dashboard editor, one entry per row (same rules as save_my_bundle_offers).
 * `form` is set for problems that aren't about one row.
 */
export function validateBundleOfferTiers(tiers: readonly { minQuantity: unknown; discountPercent: unknown }[]): {
  valid: boolean;
  rows: BundleOfferTierErrors[];
  form?: string;
} {
  const rows: BundleOfferTierErrors[] = tiers.map(() => ({}));
  let form: string | undefined;
  if (tiers.length > BUNDLE_OFFER_MAX_TIERS) form = `Add up to ${BUNDLE_OFFER_MAX_TIERS} offers.`;

  tiers.forEach((tier, index) => {
    if (!isIntegerBetween(tier.minQuantity, BUNDLE_OFFER_MIN_QUANTITY, BUNDLE_OFFER_MAX_QUANTITY)) {
      rows[index].minQuantity = `Enter a whole number of products from ${BUNDLE_OFFER_MIN_QUANTITY} to ${BUNDLE_OFFER_MAX_QUANTITY}.`;
    }
    if (!isIntegerBetween(tier.discountPercent, BUNDLE_OFFER_MIN_PERCENT, BUNDLE_OFFER_MAX_PERCENT)) {
      rows[index].discountPercent = `Enter a whole-number discount from ${BUNDLE_OFFER_MIN_PERCENT}% to ${BUNDLE_OFFER_MAX_PERCENT}%.`;
    }
  });

  const firstIndexByQuantity = new Map<number, number>();
  tiers.forEach((tier, index) => {
    if (rows[index].minQuantity || typeof tier.minQuantity !== "number") return;
    if (firstIndexByQuantity.has(tier.minQuantity)) {
      rows[index].minQuantity = `There's already an offer for ${tier.minQuantity} products.`;
    } else {
      firstIndexByQuantity.set(tier.minQuantity, index);
    }
  });

  // In quantity order, each offer must give a bigger discount than the one before it.
  const ordered = tiers
    .map((tier, index) => ({ tier, index }))
    .filter(({ index }) => !rows[index].minQuantity && !rows[index].discountPercent)
    .sort((a, b) => (a.tier.minQuantity as number) - (b.tier.minQuantity as number));
  for (let position = 1; position < ordered.length; position += 1) {
    const previous = ordered[position - 1];
    const current = ordered[position];
    if ((current.tier.discountPercent as number) <= (previous.tier.discountPercent as number)) {
      rows[current.index].discountPercent =
        `Buying ${current.tier.minQuantity as number} must save more than buying ${previous.tier.minQuantity as number} (${previous.tier.discountPercent as number}% off).`;
    }
  }

  const valid = !form && rows.every((row) => !row.minQuantity && !row.discountPercent);
  return { valid, rows, ...(form ? { form } : {}) };
}
