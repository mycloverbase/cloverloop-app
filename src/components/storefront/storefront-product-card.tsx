import Image from "next/image";
import Link from "next/link";
import { AddToCartButton } from "@/components/cart/add-to-cart-button";
import { discountPercent, formatInr } from "@/lib/cart/cart";
import type { StorefrontProductDisplay } from "@/lib/storefront/types";
import { TrackLink } from "@/components/track-link";
import "@/components/cart/cart.css";

export function StorefrontProductCard({
  product,
  storefrontUsername,
  cartStorefront,
  marketplaceCreator,
}: {
  product: StorefrontProductDisplay;
  storefrontUsername?: string;
  /** When set, paid products show an Add to cart button for this storefront. */
  cartStorefront?: { username: string; name: string } | null;
  marketplaceCreator?: { storeName: string; profileImageUrl: string | null };
}) {
  const price = product.isFree
    ? marketplaceCreator ? "Free" : "No cost"
    : formatInr(product.pricePaise);
  const discount = product.isFree ? null : discountPercent(product.pricePaise, product.compareAtPricePaise);
  const productUrl = storefrontUsername
    ? `/${encodeURIComponent(storefrontUsername)}/product/${product.id}`
    : null;
  const cardContent = (
    <>
      {product.coverImageUrl ? (
        <Image
          src={product.coverImageUrl}
          alt={`${product.name} cover`}
          width={900}
          height={900}
          unoptimized
          loading="lazy"
        />
      ) : (
        <div className="storefront-product-image-placeholder" aria-hidden="true" />
      )}
      <div className="storefront-product-copy">
        {marketplaceCreator ? (
          <>
            <div className="marketplace-product-creator">
              {marketplaceCreator.profileImageUrl ? (
                <Image
                  src={marketplaceCreator.profileImageUrl}
                  alt=""
                  width={28}
                  height={28}
                  unoptimized
                />
              ) : (
                <span className="marketplace-product-avatar-fallback" aria-hidden="true">
                  {marketplaceCreator.storeName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span>{marketplaceCreator.storeName}</span>
            </div>
            <span className="marketplace-product-type">
              {product.isFree ? "Lead Magnet" : "Paid Product"}
            </span>
          </>
        ) : null}
        {product.category ? (
          <span className="storefront-product-category">
            {product.category}{product.subcategory ? ` · ${product.subcategory}` : ""}
          </span>
        ) : null}
        <h3>
          {productUrl ? (
            // Stretched link: covers the whole card, while the cart button stays a separate control.
            marketplaceCreator ? (
              <TrackLink
                className="storefront-product-link"
                href={productUrl}
                event="marketplace_product_click"
                eventValue={product.id}
              >
                {product.name}
              </TrackLink>
            ) : (
              <Link className="storefront-product-link" href={productUrl}>{product.name}</Link>
            )
          ) : (
            product.name
          )}
        </h3>
        <p>{product.description}</p>
        <div className="storefront-product-price-row">
          {discount ? (
            <div className="storefront-product-pricing">
              <strong>{price}</strong>
              <s aria-label={`Original price ${formatInr(product.compareAtPricePaise ?? 0)}`}>
                {formatInr(product.compareAtPricePaise ?? 0)}
              </s>
            </div>
          ) : (
            <strong>{price}</strong>
          )}
          {discount ? (
            <span className="storefront-product-discount">{discount}% OFF</span>
          ) : (
            <span>{product.isFree ? "Lead Magnet" : "Digital product"}</span>
          )}
        </div>
        {!storefrontUsername ? (
          product.isFree ? (
            <button className="storefront-product-action" type="button" disabled>
              Lead Magnet delivery coming soon
            </button>
          ) : (
            <span className="storefront-product-action" aria-disabled="true">
              Product unavailable
            </span>
          )
        ) : null}
      </div>
    </>
  );

  if (productUrl) {
    return (
      <article className="storefront-product-card is-linked" id={`product-${product.id}`}>
        {cardContent}
        {cartStorefront && !product.isFree ? (
          <AddToCartButton
            storefront={cartStorefront}
            item={{
              productId: product.id,
              name: product.name,
              pricePaise: product.pricePaise,
              compareAtPricePaise: discount ? product.compareAtPricePaise ?? null : null,
              coverImageUrl: product.coverImageUrl,
            }}
          />
        ) : null}
      </article>
    );
  }

  return (
    <article className="storefront-product-card" id={`product-${product.id}`}>
      {cardContent}
    </article>
  );
}
