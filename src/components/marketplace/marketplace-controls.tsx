"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { track } from "@/lib/analytics";
import {
  marketplaceHref,
  type MarketplaceFilters,
} from "@/lib/marketplace/types";

export function MarketplaceControls({
  filters,
}: {
  filters: MarketplaceFilters;
}) {
  const router = useRouter();
  const filtersRef = useRef(filters);
  const [queryState, setQueryState] = useState({
    source: filters.query,
    value: filters.query,
  });
  const query = queryState.source === filters.query ? queryState.value : filters.query;
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  function applyFilters(
    patch: Partial<MarketplaceFilters>,
    analyticsFilter?: { name: string; value: string },
  ) {
    const routeFilters = filtersRef.current;
    const current = {
      ...routeFilters,
      query: query.trim().slice(0, 100),
    };
    const next = { ...current, ...patch, page: 1 };
    if (
      next.query === routeFilters.query &&
      next.productType === routeFilters.productType &&
      next.category === routeFilters.category &&
      next.price === routeFilters.price &&
      next.sort === routeFilters.sort &&
      routeFilters.page === 1
    ) return;

    if (next.query !== routeFilters.query && next.query) {
      track("marketplace_search", { query: next.query });
    }
    filtersRef.current = next;
    if (analyticsFilter) {
      track("marketplace_filter", {
        filter_name: analyticsFilter.name,
        filter_value: analyticsFilter.value,
      });
    }
    startTransition(() => {
      router.replace(marketplaceHref(next, 1), { scroll: false });
    });
  }

  useEffect(() => {
    const normalizedQuery = query.trim().slice(0, 100);
    if (normalizedQuery === filtersRef.current.query) return;
    const timeout = window.setTimeout(() => {
      const current = filtersRef.current;
      if (normalizedQuery === current.query) return;
      filtersRef.current = { ...current, query: normalizedQuery, page: 1 };
      if (normalizedQuery) track("marketplace_search", { query: normalizedQuery });
      startTransition(() => {
        router.replace(
          marketplaceHref(filtersRef.current, 1),
          { scroll: false },
        );
      });
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [query, router, startTransition]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedQuery = query.trim().slice(0, 100);
    applyFilters({ query: normalizedQuery });
  }

  return (
    <section
      className="marketplace-controls"
      aria-label="Search and filter products"
      aria-busy={isPending}
    >
      <form className="marketplace-search" onSubmit={submitSearch} role="search">
        <label className="visually-hidden" htmlFor="marketplace-search-input">
          Search products, topics or creators
        </label>
        <Search size={19} aria-hidden="true" />
        <input
          id="marketplace-search-input"
          type="search"
          value={query}
          maxLength={100}
          onChange={(event) => setQueryState({
            source: filters.query,
            value: event.target.value,
          })}
          placeholder="Search products, topics or creators..."
        />
        <button className="marketplace-search-button" type="submit">
          Search
        </button>
      </form>

      <span className="marketplace-controls-status" role="status" aria-live="polite">
        {isPending ? "Updating products..." : ""}
      </span>
    </section>
  );
}
