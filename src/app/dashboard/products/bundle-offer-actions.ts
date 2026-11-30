"use server";

import { revalidatePath } from "next/cache";
import { creatorAgreementIsAccepted } from "@/lib/account/creator-agreement-consent";
import { validateBundleOfferTiers, type BundleOfferTier } from "@/lib/cart/bundle-offers";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type BundleOfferActionResult = { ok: boolean; message: string };

const errorMessages: [string, string][] = [
  ["too_many_bundle_offers", "Add up to 5 bundle offers."],
  ["duplicate_bundle_quantity", "Each offer needs a different number of products."],
  ["bundle_discount_not_increasing", "Offers for more products must give a bigger discount."],
  ["invalid_bundle_offers", "Each offer needs 2 to 20 products and a whole-number discount from 1% to 90%."],
  ["storefront_required", "Create your storefront before adding bundle offers."],
  ["storefront_deletion_pending", "This storefront is scheduled for deletion, so its offers can't be changed."],
];

/** Replaces the signed-in creator's bundle tiers and turns them on or off together. */
export async function saveBundleOffersAction(tiers: unknown, enabled: unknown): Promise<BundleOfferActionResult> {
  if (!Array.isArray(tiers) || typeof enabled !== "boolean") {
    return { ok: false, message: "Your bundle offers couldn't be read. Reload the page and try again." };
  }
  const parsed = tiers.map((tier) => {
    const record = tier && typeof tier === "object" ? (tier as Record<string, unknown>) : {};
    return { minQuantity: record.minQuantity, discountPercent: record.discountPercent };
  });
  const validation = validateBundleOfferTiers(parsed);
  if (!validation.valid) {
    return {
      ok: false,
      message: validation.form
        ?? validation.rows.flatMap((row) => [row.minQuantity, row.discountPercent]).find(Boolean)
        ?? "Check your bundle offers and try again.",
    };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: "Product services are not configured." };
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    if (userError) console.error("Could not verify a bundle offer action.", userError);
    return { ok: false, message: "Please sign in again to continue." };
  }
  if (!(await creatorAgreementIsAccepted(supabase))) {
    return { ok: false, message: "Accept the Creator Agreement before managing products." };
  }

  const payload = (parsed as BundleOfferTier[]).map((tier) => ({
    min_quantity: tier.minQuantity,
    discount_percent: tier.discountPercent,
  }));
  const { data, error } = await supabase.rpc("save_my_bundle_offers", { p_tiers: payload, p_enabled: enabled });
  if (error) {
    const known = errorMessages.find(([code]) => error.message?.includes(code));
    if (!known) console.error("Bundle offers could not be saved.", { code: error.code });
    return { ok: false, message: known?.[1] ?? "Your bundle offers couldn't be saved. Please try again." };
  }

  const username = data && typeof data === "object" ? (data as { username?: unknown }).username : null;
  if (typeof username === "string" && username) revalidatePath(`/${username}`);
  revalidatePath("/dashboard/products");
  if (!payload.length) return { ok: true, message: "Bundle offers removed." };
  return {
    ok: true,
    message: enabled
      ? "Bundle offers saved. They now apply automatically in your storefront cart."
      : "Bundle offers saved and switched off. Buyers won't see them until you switch them on.",
  };
}
