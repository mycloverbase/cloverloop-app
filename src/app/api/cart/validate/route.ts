import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import {
  CART_MAX_ITEMS,
  isCartProductId,
  isCartStorefrontUsername,
  type CartProductSnapshot,
} from "@/lib/cart/cart";
import { getPublishedBundleOffers } from "@/lib/cart/bundle-offers-server";
import { getStorefrontCheckoutAvailability } from "@/lib/cart/server";

export const runtime = "nodejs";

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function positiveInteger(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Invalid cart." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid cart." }, 400);
  }

  const { storefrontUsername, productIds } = body;
  if (
    !isCartStorefrontUsername(storefrontUsername) ||
    !Array.isArray(productIds) ||
    productIds.length < 1 ||
    productIds.length > CART_MAX_ITEMS ||
    !productIds.every(isCartProductId) ||
    new Set(productIds).size !== productIds.length
  ) {
    return jsonResponse({ error: "Invalid cart." }, 400);
  }

  const admin = createSupabaseAdminClient();
  const supabase = createSupabasePublicClient();
  if (!admin || !supabase) return jsonResponse({ error: "The cart is temporarily unavailable." }, 503);

  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    const allowed = await checkFreeProductRateLimit(admin, [{ key: `cart-validate:${clientIp}`, maxRequests: 120 }]);
    if (!allowed) return jsonResponse({ error: "Too many cart updates. Please try again shortly." }, 429);
  } catch {
    return jsonResponse({ error: "The cart is temporarily unavailable." }, 503);
  }

  const username = storefrontUsername.toLowerCase();
  const [storefrontResponse, productsResponse] = await Promise.all([
    supabase.from("published_storefronts").select("store_name,username").eq("username", username).maybeSingle(),
    supabase
      .from("published_storefront_products")
      .select("id,name,is_free,price_paise,compare_at_price_paise,cover_image_path")
      .eq("username", username)
      .in("id", productIds),
  ]);
  if (storefrontResponse.error || productsResponse.error) {
    console.error("Cart products could not be validated.", {
      code: storefrontResponse.error?.code ?? productsResponse.error?.code,
    });
    return jsonResponse({ error: "The cart is temporarily unavailable." }, 503);
  }
  if (!storefrontResponse.data) {
    return jsonResponse({ error: "This storefront is no longer available.", items: [], unavailableProductIds: productIds }, 404);
  }

  const products = new Map<string, CartProductSnapshot>();
  for (const row of productsResponse.data ?? []) {
    const price = positiveInteger(row.price_paise);
    if (typeof row.id !== "string" || typeof row.name !== "string" || row.is_free !== false || !price || price < 100) continue;
    const compareAt = positiveInteger(row.compare_at_price_paise);
    products.set(row.id, {
      productId: row.id,
      name: row.name,
      pricePaise: price,
      compareAtPricePaise: compareAt && compareAt > price ? compareAt : null,
      coverImageUrl: typeof row.cover_image_path === "string"
        ? supabase.storage.from("storefront-assets").getPublicUrl(row.cover_image_path).data.publicUrl
        : null,
    });
  }
  const items = productIds.flatMap((id) => {
    const product = products.get(id);
    return product ? [product] : [];
  });

  const [checkout, bundleOffers] = await Promise.all([
    getStorefrontCheckoutAvailability(username),
    getPublishedBundleOffers(supabase, username),
  ]);

  return jsonResponse({
    storefront: { username, name: storefrontResponse.data.store_name },
    items,
    unavailableProductIds: productIds.filter((id) => !products.has(id)),
    checkout,
    bundleOffers,
  });
}
