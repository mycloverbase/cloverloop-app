import { BadgePercent } from "lucide-react";
import { bundleOfferLabel, normalizeBundleOfferTiers, type BundleOfferTier } from "@/lib/cart/bundle-offers";
import "./bundle-offers.css";

/** "Buy more, save more" tiers on the storefront (full) and product page (compact). */
export function StorefrontBundleBanner({
  tiers,
  compact = false,
}: {
  tiers: readonly BundleOfferTier[];
  compact?: boolean;
}) {
  const offers = normalizeBundleOfferTiers(tiers);
  if (!offers.length) return null;
  return (
    <aside
      className={`storefront-bundle-banner${compact ? " is-compact" : ""}`}
      aria-label={compact ? "Bundle and save" : "Buy more, save more"}
    >
      <p className="storefront-bundle-banner-heading">
        <BadgePercent size={compact ? 16 : 18} aria-hidden="true" />
        {compact ? "Bundle and save" : "Buy more, save more"}
      </p>
      <ul className="storefront-bundle-banner-chips">
        {offers.map((tier) => <li key={tier.minQuantity}>{bundleOfferLabel(tier)}</li>)}
      </ul>
      {compact ? null : (
        <p className="storefront-bundle-banner-note">Add paid products to your cart; the best offer is applied automatically at checkout.</p>
      )}
    </aside>
  );
}
