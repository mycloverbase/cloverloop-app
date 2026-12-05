"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
import { track } from "@/lib/analytics";
import {
  marketplaceHref,
  type MarketplaceFilters,
} from "@/lib/marketplace/types";

export function MarketplaceCategoryFilter({
  filters,
  categories,
}: {
  filters: MarketplaceFilters;
  categories: string[];
}) {
  const router = useRouter();
  const filtersRef = useRef(filters);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  function applyFilters(
    patch: Partial<MarketplaceFilters>,
    analyticsFilter: { name: string; value: string },
  ) {
    const current = filtersRef.current;
    const next = { ...current, ...patch, page: 1 };
    if (
      next.query === current.query &&
      next.productType === current.productType &&
      next.category === current.category &&
      next.price === current.price &&
      next.sort === current.sort &&
      current.page === 1
    ) return;

    filtersRef.current = next;
    track("marketplace_filter", {
      filter_name: analyticsFilter.name,
      filter_value: analyticsFilter.value,
    });
    startTransition(() => {
      router.replace(marketplaceHref(next, 1), { scroll: false });
    });
  }

  function chooseCategory(category: string) {
    if (category === filtersRef.current.category) return;
    applyFilters({ category }, {
      name: "category",
      value: category || "all",
    });
  }

  return (
    <div className="marketplace-category-toolbar" aria-busy={isPending}>
      <nav
        className="storefront-catalog-filters marketplace-category-filters"
        aria-label="Marketplace categories"
      >
        <button
          type="button"
          className={filters.category === "" ? "selected" : ""}
          aria-pressed={filters.category === ""}
          onClick={() => chooseCategory("")}
        >
          All
        </button>
        {categories.map((category) => (
          <button
            type="button"
            className={filters.category === category ? "selected" : ""}
            aria-pressed={filters.category === category}
            key={category}
            onClick={() => chooseCategory(category)}
          >
            {category}
          </button>
        ))}
      </nav>

      <div className="marketplace-toolbar-actions">
        <details className="marketplace-filter-menu">
          <summary
            className="marketplace-filter-trigger"
            aria-label="Filter products"
            title="Filter products"
          >
            <SlidersHorizontal size={18} aria-hidden="true" />
          </summary>
          <div className="marketplace-filter-popover">
            <label>
              <span>Product type</span>
              <select
                value={filters.productType}
                onChange={(event) => {
                  const value = event.target.value as MarketplaceFilters["productType"];
                  applyFilters({ productType: value }, { name: "type", value });
                }}
              >
                <option value="all">All types</option>
                <option value="digital">Digital Product</option>
                <option value="course">Courses</option>
              </select>
            </label>

            <label>
              <span>Price range</span>
              <select
                value={filters.price}
                onChange={(event) => {
                  const value = event.target.value as MarketplaceFilters["price"];
                  applyFilters({ price: value }, { name: "price", value });
                }}
              >
                <option value="all">All prices</option>
                <option value="free">Free</option>
                <option value="paid">Paid</option>
              </select>
            </label>
          </div>
        </details>

        <details className="marketplace-sort-menu">
          <summary className="marketplace-sort-trigger">Sort</summary>
          <div className="marketplace-sort-popover">
            <label>
              <span>Sort products</span>
              <select
                value={filters.sort}
                onChange={(event) => {
                  const value = event.target.value as MarketplaceFilters["sort"];
                  applyFilters({ sort: value }, { name: "sort", value });
                }}
              >
                <option value="recent">Recently added</option>
                <option value="price_low">Price: low to high</option>
                <option value="price_high">Price: high to low</option>
                <option value="alphabetical">Alphabetical</option>
              </select>
            </label>
          </div>
        </details>
      </div>
    </div>
  );
}
