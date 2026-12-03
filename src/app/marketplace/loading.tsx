import { PublicLayout } from "@/components/public-layout";
import "./marketplace.css";

export default function MarketplaceLoading() {
  return (
    <PublicLayout>
      <section className="marketplace-hero" aria-busy="true">
        <div className="page-width marketplace-hero-inner">
          <span className="eyebrow">CloverLoop Marketplace</span>
          <h1>Discover Digital Products</h1>
          <p>Explore resources, guides, templates, courses and more from independent creators.</p>
          <div className="marketplace-loading-control" />
        </div>
      </section>
      <section className="page-width marketplace-results" aria-label="Loading products">
        <div className="marketplace-product-grid">
          {Array.from({ length: 8 }, (_, index) => (
            <div className="marketplace-card-skeleton" key={index}>
              <div />
              <span />
              <span />
            </div>
          ))}
        </div>
      </section>
    </PublicLayout>
  );
}
