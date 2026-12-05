export type MarketplaceProductType = "all" | "digital" | "course";
export type MarketplacePriceFilter = "all" | "free" | "paid";
export type MarketplaceSort = "recent" | "price_low" | "price_high" | "alphabetical";

export type MarketplaceFilters = {
  query: string;
  excludeUsername: string;
  productType: MarketplaceProductType;
  category: string;
  price: MarketplacePriceFilter;
  sort: MarketplaceSort;
  page: number;
};

export type MarketplaceSearchParams = Record<string, string | string[] | undefined>;

export const MARKETPLACE_PAGE_SIZE = 20;

function firstValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : value?.length === 1 ? value[0] : undefined;
}

export function parseMarketplaceFilters(params: MarketplaceSearchParams): MarketplaceFilters {
  const rawPage = firstValue(params.page);
  const page = rawPage && /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1;
  const rawExcludeUsername = (firstValue(params.exclude) ?? "").trim();
  const rawType = firstValue(params.type);
  const rawPrice = firstValue(params.price);
  const rawSort = firstValue(params.sort);

  return {
    query: (firstValue(params.q) ?? "").trim().slice(0, 100),
    excludeUsername: /^[a-z0-9_-]{1,30}$/i.test(rawExcludeUsername)
      ? rawExcludeUsername.toLowerCase()
      : "",
    productType:
      rawType === "digital" || rawType === "course" ? rawType : "all",
    category: (firstValue(params.category) ?? "").trim().slice(0, 50),
    price: rawPrice === "free" || rawPrice === "paid" ? rawPrice : "all",
    sort:
      rawSort === "price_low" || rawSort === "price_high" || rawSort === "alphabetical"
        ? rawSort
        : "recent",
    page: page <= 100000 ? page : 1,
  };
}

export function marketplaceHref(filters: MarketplaceFilters, page = filters.page): string {
  const params = new URLSearchParams();
  if (filters.query) params.set("q", filters.query);
  if (filters.productType !== "all") params.set("type", filters.productType);
  if (filters.category) params.set("category", filters.category);
  if (filters.excludeUsername) params.set("exclude", filters.excludeUsername);
  if (filters.price !== "all") params.set("price", filters.price);
  if (filters.sort !== "recent") params.set("sort", filters.sort);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/marketplace?${query}` : "/marketplace";
}

export function hasMarketplaceFilters(filters: MarketplaceFilters): boolean {
  return Boolean(
    filters.query ||
      filters.excludeUsername ||
      filters.productType !== "all" ||
      filters.category ||
      filters.price !== "all" ||
      filters.sort !== "recent" ||
      filters.page > 1,
  );
}
