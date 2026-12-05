import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PublicLayout } from "@/components/public-layout";
import { MarketplaceControls } from "@/components/marketplace/marketplace-controls";
import { MarketplaceCategoryFilter } from "@/components/marketplace/marketplace-category-filter";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import {
  hasMarketplaceFilters,
  marketplaceHref,
  parseMarketplaceFilters,
  type MarketplaceSearchParams,
} from "@/lib/marketplace/types";
import {
  searchMarketplace,
  type MarketplaceProduct,
} from "@/lib/marketplace/server";
import { PRODUCTION_URL } from "@/lib/site";
import type { StorefrontProductDisplay } from "@/lib/storefront/types";
import "./marketplace.css";

const pageTitle = "Marketplace | Discover Digital Products on CloverLoop";
const pageDescription =
  "Explore resources, guides, templates, courses and more from independent creators on CloverLoop.";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<MarketplaceSearchParams>;
}): Promise<Metadata> {
  const filters = parseMarketplaceFilters(await searchParams);
  const indexable = !hasMarketplaceFilters(filters);
  return {
    title: pageTitle,
    description: pageDescription,
    alternates: { canonical: `${PRODUCTION_URL}/marketplace` },
    robots: { index: indexable, follow: true },
    openGraph: {
      type: "website",
      title: pageTitle,
      description: pageDescription,
      url: `${PRODUCTION_URL}/marketplace`,
      siteName: "CloverLoop",
      images: ["/images/home/hero.webp"],
    },
    twitter: {
      card: "summary_large_image",
      title: pageTitle,
      description: pageDescription,
      images: ["/images/home/hero.webp"],
    },
  };
}

function toStorefrontProduct(product: MarketplaceProduct): StorefrontProductDisplay {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    category: product.category,
    subcategory: product.subcategory,
    productType: product.productType,
    isFree: product.isFree,
    pricePaise: product.pricePaise,
    coverImageUrl: product.coverImageUrl,
    media: [],
  };
}

export default async function MarketplacePage({
  searchParams,
}: {
  searchParams: Promise<MarketplaceSearchParams>;
}) {
  const filters = parseMarketplaceFilters(await searchParams);
  const result = await searchMarketplace(filters);
  if (result.ok) {
    const lastPage = Math.max(1, Math.ceil(result.value.total / result.value.pageSize));
    if (filters.page > lastPage) {
      redirect(marketplaceHref(filters, lastPage));
    }
  }
  const productListSchema = result.ok
    ? {
        "@context": "https://schema.org",
        "@type": "ItemList",
        itemListElement: result.value.products.map((product, index) => {
          const productUrl =
            `${PRODUCTION_URL}/${encodeURIComponent(product.storefrontUsername)}/product/${product.id}`;
          return {
            "@type": "ListItem",
            position: (result.value.page - 1) * result.value.pageSize + index + 1,
            url: productUrl,
            item: {
              "@type": "Product",
              name: product.name,
              description: product.description,
              ...(product.coverImageUrl ? { image: [product.coverImageUrl] } : {}),
              offers: {
                "@type": "Offer",
                url: productUrl,
                price: (product.pricePaise / 100).toFixed(2),
                priceCurrency: "INR",
                seller: {
                  "@type": "Organization",
                  name: product.storefrontName,
                },
              },
            },
          };
        }),
      }
    : null;
  const categoryFilter = result.ok && result.value.categories.length > 0 ? (
    <MarketplaceCategoryFilter
      filters={filters}
      categories={result.value.categories}
    />
  ) : null;

  return (
    <PublicLayout>
      <section className="marketplace-hero">
        <div className="page-width marketplace-hero-inner">
          <span className="eyebrow">CloverLoop Marketplace</span>
          <h1>Discover More from Independent Creators</h1>
          <p>
            Browse published Paid Products and Lead Magnets from creators
            across CloverLoop.
          </p>
          {result.ok ? (
            <MarketplaceControls filters={filters} />
          ) : null}
        </div>
      </section>

      <section className="page-width marketplace-results" aria-live="polite">
        {!result.ok ? (
          <div className="marketplace-empty-state" role="alert">
            <h2>Marketplace is temporarily unavailable</h2>
            <p>We couldn&apos;t load products right now. Please try again.</p>
            <Link className="button marketplace-retry" href={marketplaceHref(filters)}>
              Try again
            </Link>
          </div>
        ) : result.value.products.length === 0 ? (
          <>
            {categoryFilter}
            <div className="marketplace-empty-state">
              <h2>
                {result.value.total === 0 && !hasMarketplaceFilters(filters)
                  ? "No products available yet"
                  : "No products match your search"}
              </h2>
              <p>
                {result.value.total === 0 && !hasMarketplaceFilters(filters)
                  ? "Check back soon to discover products from CloverLoop creators."
                  : "Try a different search or clear some filters to see more products."}
              </p>
              {hasMarketplaceFilters(filters) ? (
                <Link className="button marketplace-retry" href="/marketplace">
                  Clear filters
                </Link>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div className="marketplace-results-heading">
              <div>
                <span className="eyebrow">Explore the catalogue</span>
                <h2>Products from independent creators</h2>
              </div>
              <p>
                {result.value.total.toLocaleString("en-IN")}{" "}
                {result.value.total === 1 ? "product" : "products"}
              </p>
            </div>
            {categoryFilter}
            <div className="marketplace-product-grid" aria-busy="false">
              {result.value.products.map((product) => (
                <StorefrontProductCard
                  key={product.id}
                  product={toStorefrontProduct(product)}
                  storefrontUsername={product.storefrontUsername}
                  marketplaceCreator={{
                    storeName: product.storefrontName,
                    profileImageUrl: product.profileImageUrl,
                  }}
                />
              ))}
            </div>
            {Math.ceil(result.value.total / result.value.pageSize) > 1 ? (
              <nav className="marketplace-pagination" aria-label="Marketplace pages">
                {filters.page > 1 ? (
                  <Link href={marketplaceHref(filters, filters.page - 1)} rel="prev">
                    Previous
                  </Link>
                ) : <span aria-disabled="true">Previous</span>}
                <span>
                  Page {filters.page} of{" "}
                  {Math.ceil(result.value.total / result.value.pageSize)}
                </span>
                {filters.page < Math.ceil(result.value.total / result.value.pageSize) ? (
                  <Link href={marketplaceHref(filters, filters.page + 1)} rel="next">
                    Next
                  </Link>
                ) : <span aria-disabled="true">Next</span>}
              </nav>
            ) : null}
          </>
        )}
      </section>
      {productListSchema ? (
        <script
          id="marketplace-product-list"
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(productListSchema).replace(/</g, "\\u003c"),
          }}
        />
      ) : null}
    </PublicLayout>
  );
}
