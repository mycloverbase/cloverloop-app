import { createSupabasePublicClient } from "@/lib/supabase/public";
import {
  storefrontImageUrl,
  storefrontProfileImageUrl,
} from "@/lib/storefront/image-urls";
import {
  MARKETPLACE_PAGE_SIZE,
  type MarketplaceFilters,
} from "@/lib/marketplace/types";

type MarketplaceSupabaseClient = NonNullable<ReturnType<typeof createSupabasePublicClient>>;

export type MarketplaceProduct = {
  id: string;
  name: string;
  description: string;
  category: string;
  subcategory: string;
  productType: "digital";
  isFree: boolean;
  pricePaise: number;
  coverImageUrl: string | null;
  storefrontUsername: string;
  storefrontName: string;
  profileImageUrl: string | null;
};

export type MarketplaceResults = {
  total: number;
  page: number;
  pageSize: number;
  categories: string[];
  products: MarketplaceProduct[];
};

export type MarketplaceQueryResult =
  | { ok: true; value: MarketplaceResults }
  | { ok: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): number | null {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isValidProfileImagePath(value: string): boolean {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  return new RegExp(`^(?:${uuid}\\.webp|${uuid}\\/${uuid}\\.webp)$`, "i").test(value);
}

function parseMarketplaceProduct(
  value: unknown,
  supabase: MarketplaceSupabaseClient,
): MarketplaceProduct | null {
  if (!isRecord(value)) return null;
  const pricePaise = nonNegativeInteger(value.price_paise);
  if (
    !isUuid(value.id) ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    typeof value.description !== "string" ||
    typeof value.category !== "string" ||
    typeof value.subcategory !== "string" ||
    value.product_type !== "digital" ||
    typeof value.is_free !== "boolean" ||
    pricePaise === null ||
    (value.is_free ? pricePaise !== 0 : pricePaise === 0) ||
    typeof value.username !== "string" ||
    !/^[a-z0-9_-]{1,30}$/.test(value.username) ||
    typeof value.store_name !== "string" ||
    !value.store_name.trim() ||
    (value.cover_image_path !== null && typeof value.cover_image_path !== "string") ||
    (value.profile_image_path !== null && typeof value.profile_image_path !== "string")
  ) {
    return null;
  }

  const profileImagePath = value.profile_image_path;
  if (typeof profileImagePath === "string" && !isValidProfileImagePath(profileImagePath)) {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    description: value.description,
    category: value.category,
    subcategory: value.subcategory,
    productType: "digital",
    isFree: value.is_free,
    pricePaise,
    coverImageUrl: storefrontImageUrl(supabase, value.cover_image_path),
    storefrontUsername: value.username,
    storefrontName: value.store_name,
    profileImageUrl: storefrontProfileImageUrl(supabase, profileImagePath),
  };
}

export function parseMarketplaceResponse(
  value: unknown,
  supabase: MarketplaceSupabaseClient,
): MarketplaceResults | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.categories)
  ) return null;
  const total = nonNegativeInteger(value.total);
  const page = nonNegativeInteger(value.page);
  if (total === null || page === null || page < 1 || value.page_size !== MARKETPLACE_PAGE_SIZE) {
    return null;
  }

  const categories = value.categories.filter(
    (category): category is string => typeof category === "string" && Boolean(category.trim()),
  );
  const products = value.items.map((item) => parseMarketplaceProduct(item, supabase));
  if (products.some((product) => product === null)) return null;

  return {
    total,
    page,
    pageSize: MARKETPLACE_PAGE_SIZE,
    categories: [...new Set(categories)],
    products: products.filter((product): product is MarketplaceProduct => product !== null),
  };
}

export async function searchMarketplace(
  filters: MarketplaceFilters,
): Promise<MarketplaceQueryResult> {
  const supabase = createSupabasePublicClient();
  if (!supabase) {
    console.error("Marketplace results are unavailable because public Supabase access is not configured.");
    return { ok: false };
  }

  const { data, error } = await supabase.rpc("search_marketplace_products", {
    p_query: filters.query || null,
    p_excluded_username: filters.excludeUsername || null,
    p_product_type: filters.productType,
    p_category: filters.category || null,
    p_price_filter: filters.price,
    p_sort: filters.sort,
    p_page: filters.page,
  });
  if (error) {
    console.error("Could not load marketplace products.", error);
    return { ok: false };
  }

  const value = parseMarketplaceResponse(data, supabase);
  if (!value) {
    console.error("The marketplace response returned by Supabase is invalid.");
    return { ok: false };
  }
  return { ok: true, value };
}
