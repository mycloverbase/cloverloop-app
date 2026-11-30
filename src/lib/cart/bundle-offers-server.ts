import "server-only";
import { bundleOfferTiersFromRows, type BundleOfferTier } from "@/lib/cart/bundle-offers";
import type { createSupabasePublicClient } from "@/lib/supabase/public";

type PublicClient = ReturnType<typeof createSupabasePublicClient>;

/**
 * Active bundle tiers of a published storefront, sorted by quantity. Returns [] on any error so
 * a failure never blocks the storefront or the cart (checkout recalculates in the database).
 */
export async function getPublishedBundleOffers(
  publicClient: PublicClient | null,
  username: string,
): Promise<BundleOfferTier[]> {
  if (!publicClient) return [];
  try {
    // No .order(): rows are sorted by bundleOfferTiersFromRows.
    const result: { data?: unknown; error?: unknown } | undefined = await publicClient
      .from("published_storefront_bundle_offers")
      .select("min_quantity,discount_percent")
      .eq("username", username.toLowerCase());
    if (!result || result.error || !Array.isArray(result.data)) return [];
    return bundleOfferTiersFromRows(result.data);
  } catch {
    return [];
  }
}
