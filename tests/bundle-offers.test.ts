import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));

import {
  bestBundleOffer,
  bundleDiscountPaise,
  bundleOfferLabel,
  bundleOfferTiersFromRows,
  cartTotalsWithBundle,
  nextBundleOffer,
  normalizeBundleOfferTiers,
  validateBundleOfferTiers,
} from "@/lib/cart/bundle-offers";
import { getPublishedBundleOffers } from "@/lib/cart/bundle-offers-server";
import { cartTotals } from "@/lib/cart/cart";
import { getOrderEmail } from "@/lib/razorpay/purchase-email";

const tiers = [
  { minQuantity: 3, discountPercent: 20 },
  { minQuantity: 2, discountPercent: 10 },
];

const item = (pricePaise: number, compareAtPricePaise: number | null = null) => ({ pricePaise, compareAtPricePaise });

describe("bundle offer tiers", () => {
  it("picks the single best tier the cart qualifies for, never stacking", () => {
    expect(bestBundleOffer(tiers, 1)).toBeNull();
    expect(bestBundleOffer(tiers, 2)).toEqual({ minQuantity: 2, discountPercent: 10 });
    expect(bestBundleOffer(tiers, 3)).toEqual({ minQuantity: 3, discountPercent: 20 });
    expect(bestBundleOffer(tiers, 9)).toEqual({ minQuantity: 3, discountPercent: 20 });
  });

  it("finds the next tier to aim for", () => {
    expect(nextBundleOffer(tiers, 1)).toEqual({ minQuantity: 2, discountPercent: 10 });
    expect(nextBundleOffer(tiers, 2)).toEqual({ minQuantity: 3, discountPercent: 20 });
    expect(nextBundleOffer(tiers, 3)).toBeNull();
  });

  it("drops invalid, duplicate and non-increasing tiers from untrusted data", () => {
    expect(normalizeBundleOfferTiers([
      { minQuantity: 4, discountPercent: 15 },
      { minQuantity: 2, discountPercent: 10 },
      { minQuantity: 2, discountPercent: 30 },
      { minQuantity: 3, discountPercent: 5 },
      { minQuantity: 1, discountPercent: 50 },
      { minQuantity: 5, discountPercent: 95 },
      { minQuantity: 6, discountPercent: 12.5 },
    ])).toEqual([{ minQuantity: 2, discountPercent: 10 }, { minQuantity: 4, discountPercent: 15 }]);
    expect(bundleOfferTiersFromRows([{ min_quantity: 3, discount_percent: 20 }, { min_quantity: "2", discount_percent: "10" }, null])).toEqual([
      { minQuantity: 2, discountPercent: 10 },
      { minQuantity: 3, discountPercent: 20 },
    ]);
    expect(bundleOfferTiersFromRows(null)).toEqual([]);
  });

  it("labels tiers", () => {
    expect(bundleOfferLabel({ minQuantity: 2, discountPercent: 10 })).toBe("Buy 2, get 10% off");
  });
});

describe("bundle discount rounding (mirrors public.bundle_offer_for_cart)", () => {
  it.each([
    [79800, 10, 7980],
    [99799, 20, 19959],
    [200, 90, 100],
    [100, 50, 0],
    [0, 10, 0],
  ])("%i paise at %i%% gives %i", (subtotal, percent, expected) => {
    expect(bundleDiscountPaise(subtotal, percent)).toBe(expected);
  });
});

describe("cart totals with bundle offers", () => {
  it("applies the best tier to the subtotal and adds it to savings", () => {
    const totals = cartTotalsWithBundle([item(49900, 99900), item(29900)], tiers);
    expect(totals).toEqual({
      itemCount: 2,
      subtotalPaise: 79800,
      bundleOffer: { minQuantity: 2, discountPercent: 10 },
      bundleDiscountPaise: 7980,
      totalPaise: 71820,
      savingsPaise: 50000 + 7980,
      nextOffer: { minQuantity: 3, discountPercent: 20 },
    });
  });

  it("has no bundle line below the first tier, and leaves cartTotals unchanged", () => {
    const totals = cartTotalsWithBundle([item(49900)], tiers);
    expect(totals.bundleOffer).toBeNull();
    expect(totals.totalPaise).toBe(49900);
    expect(totals.nextOffer).toEqual({ minQuantity: 2, discountPercent: 10 });
    expect(cartTotals([item(49900), item(29900)])).toEqual({ itemCount: 2, subtotalPaise: 79800, totalPaise: 79800, savingsPaise: 0 });
  });

  it("never charges less than ₹1", () => {
    const totals = cartTotalsWithBundle([item(100), item(100)], [{ minQuantity: 2, discountPercent: 90 }]);
    expect(totals.bundleDiscountPaise).toBe(100);
    expect(totals.totalPaise).toBe(100);
  });
});

describe("bundle offer validation", () => {
  it("accepts valid tiers in any order", () => {
    expect(validateBundleOfferTiers(tiers).valid).toBe(true);
  });

  it("reports problems per row", () => {
    const result = validateBundleOfferTiers([
      { minQuantity: 1, discountPercent: 10 },
      { minQuantity: 3, discountPercent: 95 },
      { minQuantity: 4, discountPercent: 20 },
      { minQuantity: 4, discountPercent: 30 },
      { minQuantity: 5, discountPercent: 15 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.rows[0].minQuantity).toMatch(/2 to 20/);
    expect(result.rows[1].discountPercent).toMatch(/1% to 90%/);
    expect(result.rows[3].minQuantity).toMatch(/already an offer for 4/);
    expect(result.rows[4].discountPercent).toMatch(/Buying 5 must save more than buying 4 \(20% off\)/);
  });

  it("limits the number of offers", () => {
    const six = [2, 3, 4, 5, 6, 7].map((minQuantity, index) => ({ minQuantity, discountPercent: 5 + index }));
    expect(validateBundleOfferTiers(six)).toEqual(expect.objectContaining({ valid: false, form: "Add up to 5 offers." }));
  });

  it("rejects missing and fractional numbers", () => {
    const result = validateBundleOfferTiers([{ minQuantity: Number.NaN, discountPercent: 2.5 }]);
    expect(result.rows[0].minQuantity).toBeTruthy();
    expect(result.rows[0].discountPercent).toBeTruthy();
  });
});

describe("published bundle offers", () => {
  it("reads the public view and returns [] on errors", async () => {
    const eq = vi.fn(async () => ({ data: [{ min_quantity: 2, discount_percent: 10 }], error: null }));
    const client = { from: vi.fn(() => ({ select: vi.fn(() => ({ eq })) })) };
    expect(await getPublishedBundleOffers(client as never, "Creator-A")).toEqual([{ minQuantity: 2, discountPercent: 10 }]);
    expect(client.from).toHaveBeenCalledWith("published_storefront_bundle_offers");
    expect(eq).toHaveBeenCalledWith("username", "creator-a");
    const failing = { from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(async () => ({ data: null, error: { code: "42501" } })) })) })) };
    expect(await getPublishedBundleOffers(failing as never, "creator-a")).toEqual([]);
    expect(await getPublishedBundleOffers(null, "creator-a")).toEqual([]);
  });
});

describe("purchase email", () => {
  const job = {
    customer_name: "Buyer",
    storefront_name: "Creator A",
    amount_paise: 71820,
    currency: "INR",
    razorpay_order_id: "order_test123",
    order_number: "CL-100042",
    items: [
      { order_item_id: "i1", product_id: "p1", name: "Guide", unit_price_paise: 49900, original_price_paise: null, entitlement_id: "e1", expires_at: "2099-01-01T00:00:00.000Z", max_downloads: 3, download_count: 0, available: true },
      { order_item_id: "i2", product_id: "p2", name: "Workbook", unit_price_paise: 29900, original_price_paise: null, entitlement_id: "e2", expires_at: "2099-01-01T00:00:00.000Z", max_downloads: 3, download_count: 0, available: true },
    ],
  };

  it("shows the bundle discount before the total paid", () => {
    const email = getOrderEmail(job, new Map([["p1", "https://cloverloop.test/a"], ["p2", "https://cloverloop.test/b"]]));
    expect(email.text).toContain("Bundle discount: −₹79.80\nTotal paid: ₹718.20");
    expect(email.html).toContain("Bundle discount");
    expect(email.html.indexOf("Bundle discount")).toBeLessThan(email.html.indexOf("Total paid"));
  });

  it("has no bundle line when nothing was discounted", () => {
    const email = getOrderEmail({ ...job, amount_paise: 79800 }, new Map());
    expect(email.text).not.toContain("Bundle discount");
    expect(email.html).not.toContain("Bundle discount");
  });
});
