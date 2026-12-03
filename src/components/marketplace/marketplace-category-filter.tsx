"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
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
  const [isPending, startTransition] = useTransition();

  function chooseCategory(category: string) {
    if (category === filters.category) return;
    const next = { ...filters, category, page: 1 };
    track("marketplace_filter", {
      filter_name: "category",
      filter_value: category || "all",
    });
    startTransition(() => {
      router.replace(marketplaceHref(next, 1), { scroll: false });
    });
  }

  return (
    <nav
      className="storefront-catalog-filters marketplace-category-filters"
      aria-label="Marketplace categories"
      aria-busy={isPending}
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
  );
}
