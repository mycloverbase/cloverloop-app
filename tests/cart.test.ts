import { describe, expect, it } from "vitest";
import {
  CART_MAX_ITEMS,
  cartTotals,
  discountPercent,
  isCartStorefrontUsername,
  parseCart,
  reconcileCart,
  type CartItem,
} from "@/lib/cart/cart";

function productId(index: number) {
  return `${index.toString(16).padStart(8, "0")}-38c3-4f4f-a20d-fc2f9192b33e`;
}

function item(index: number, pricePaise = 19900, compareAtPricePaise: number | null = null): CartItem {
  return { productId: productId(index), name: `Product ${index}`, pricePaise, compareAtPricePaise, coverImageUrl: null };
}

describe("cart pricing", () => {
  it("adds up prices and savings from original prices", () => {
    expect(cartTotals([item(1, 29900, 49900), item(2, 19900)])).toEqual({
      itemCount: 2,
      subtotalPaise: 49800,
      totalPaise: 49800,
      savingsPaise: 20000,
    });
  });

  it("ignores original prices that are not above the selling price", () => {
    expect(cartTotals([item(1, 29900, 19900)]).savingsPaise).toBe(0);
    expect(discountPercent(29900, 29900)).toBeNull();
    expect(discountPercent(29900, null)).toBeNull();
    expect(discountPercent(29900, 49900)).toBe(40);
  });
});

describe("stored cart parsing", () => {
  it("discards malformed carts", () => {
    expect(parseCart(null)).toBeNull();
    expect(parseCart({ version: 2, storefrontUsername: "creator-a", storefrontName: "A", items: [] })).toBeNull();
    expect(parseCart({ version: 1, storefrontUsername: "bad name!", storefrontName: "A", items: [] })).toBeNull();
  });

  it("drops invalid and duplicate items, caps the cart size and sanitises prices", () => {
    const cart = parseCart({
      version: 1,
      storefrontUsername: "Creator_A",
      storefrontName: "Creator A",
      items: [
        item(1, 29900, 19900),
        item(1),
        { ...item(2), pricePaise: -5 },
        { ...item(3), productId: "not-a-uuid" },
        { ...item(4), pricePaise: 1.5 },
        ...Array.from({ length: CART_MAX_ITEMS + 5 }, (_, index) => item(index + 10)),
      ],
    });
    expect(cart?.storefrontUsername).toBe("creator_a");
    expect(cart?.items[0]).toEqual({ ...item(1, 29900), compareAtPricePaise: null });
    expect(cart?.items.map((entry) => entry.productId)).not.toContain(productId(2));
    expect(new Set(cart?.items.map((entry) => entry.productId)).size).toBe(cart?.items.length);
    expect(cart!.items.length).toBeLessThanOrEqual(CART_MAX_ITEMS);
  });

  it("accepts the storefront username format used by the app", () => {
    expect(isCartStorefrontUsername("creator_a-1")).toBe(true);
    expect(isCartStorefrontUsername("-creator")).toBe(false);
  });
});

describe("cart reconciliation", () => {
  it("applies server prices and reports removed or repriced products", () => {
    const { items, changes } = reconcileCart(
      [item(1, 29900), item(2, 19900), item(3, 9900)],
      [
        { ...item(1, 34900, 49900), name: "Product 1 (updated)" },
        item(3, 9900),
      ],
    );
    expect(items.map((entry) => [entry.productId, entry.pricePaise, entry.compareAtPricePaise])).toEqual([
      [productId(1), 34900, 49900],
      [productId(3), 9900, null],
    ]);
    expect(changes).toEqual([
      {
        type: "price_changed",
        productId: productId(1),
        name: "Product 1 (updated)",
        previousPaise: 29900,
        currentPaise: 34900,
      },
      { type: "removed", productId: productId(2), name: "Product 2" },
    ]);
  });

  it("reports nothing when the cart is current", () => {
    expect(reconcileCart([item(1)], [item(1)]).changes).toEqual([]);
  });
});
