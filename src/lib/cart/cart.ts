export const CART_MAX_ITEMS = 20;

export type CartItem = {
  productId: string;
  name: string;
  pricePaise: number;
  compareAtPricePaise: number | null;
  coverImageUrl: string | null;
};

export type Cart = {
  version: 1;
  storefrontUsername: string;
  storefrontName: string;
  items: CartItem[];
};

export type CartProductSnapshot = CartItem;

export type CartChange =
  | { type: "price_changed"; productId: string; name: string; previousPaise: number; currentPaise: number }
  | { type: "removed"; productId: string; name: string };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const usernamePattern = /^[a-z0-9][a-z0-9_-]{0,78}[a-z0-9]$/i;

export function isCartProductId(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

export function isCartStorefrontUsername(value: unknown): value is string {
  return typeof value === "string" && usernamePattern.test(value);
}

export function formatInr(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

export function discountPercent(pricePaise: number, compareAtPricePaise: number | null | undefined): number | null {
  if (!compareAtPricePaise || compareAtPricePaise <= pricePaise) return null;
  const percent = Math.round(((compareAtPricePaise - pricePaise) / compareAtPricePaise) * 100);
  return percent >= 1 ? percent : null;
}

export function cartTotals(items: Pick<CartItem, "pricePaise" | "compareAtPricePaise">[]) {
  const totalPaise = items.reduce((total, item) => total + item.pricePaise, 0);
  const originalPaise = items.reduce(
    (total, item) => total + Math.max(item.pricePaise, item.compareAtPricePaise ?? item.pricePaise),
    0,
  );
  return {
    itemCount: items.length,
    subtotalPaise: totalPaise,
    totalPaise,
    savingsPaise: originalPaise - totalPaise,
  };
}

/** Parses an untrusted stored cart; anything malformed is discarded. */
export function parseCart(value: unknown): Cart | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const cart = value as Record<string, unknown>;
  if (
    cart.version !== 1 ||
    !isCartStorefrontUsername(cart.storefrontUsername) ||
    typeof cart.storefrontName !== "string" ||
    !Array.isArray(cart.items)
  ) return null;
  const seen = new Set<string>();
  const items: CartItem[] = [];
  for (const raw of cart.items.slice(0, CART_MAX_ITEMS)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (
      !isCartProductId(item.productId) ||
      seen.has(item.productId) ||
      typeof item.name !== "string" ||
      typeof item.pricePaise !== "number" ||
      !Number.isSafeInteger(item.pricePaise) ||
      item.pricePaise <= 0
    ) continue;
    seen.add(item.productId);
    items.push({
      productId: item.productId,
      name: item.name.slice(0, 200),
      pricePaise: item.pricePaise,
      compareAtPricePaise:
        typeof item.compareAtPricePaise === "number" && item.compareAtPricePaise > item.pricePaise
          ? item.compareAtPricePaise
          : null,
      coverImageUrl: typeof item.coverImageUrl === "string" ? item.coverImageUrl : null,
    });
  }
  return {
    version: 1,
    storefrontUsername: cart.storefrontUsername.toLowerCase(),
    storefrontName: cart.storefrontName.slice(0, 120),
    items,
  };
}

/** Applies authoritative server data to the cart and reports what changed for the buyer. */
export function reconcileCart(
  items: CartItem[],
  current: CartProductSnapshot[],
): { items: CartItem[]; changes: CartChange[] } {
  const byId = new Map(current.map((product) => [product.productId, product]));
  const changes: CartChange[] = [];
  const next: CartItem[] = [];
  for (const item of items) {
    const product = byId.get(item.productId);
    if (!product) {
      changes.push({ type: "removed", productId: item.productId, name: item.name });
      continue;
    }
    if (product.pricePaise !== item.pricePaise) {
      changes.push({
        type: "price_changed",
        productId: item.productId,
        name: product.name,
        previousPaise: item.pricePaise,
        currentPaise: product.pricePaise,
      });
    }
    next.push(product);
  }
  return { items: next, changes };
}
