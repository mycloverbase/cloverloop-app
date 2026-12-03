import { describe, expect, it } from "vitest";
import {
  hasMarketplaceFilters,
  marketplaceHref,
  parseMarketplaceFilters,
} from "@/lib/marketplace/types";

describe("marketplace filters", () => {
  it("parses supported filters and bounds user-controlled values", () => {
    expect(parseMarketplaceFilters({
      q: "  creator templates  ",
      type: "course",
      category: "Templates",
      price: "free",
      sort: "alphabetical",
      page: "4",
    })).toEqual({
      query: "creator templates",
      productType: "course",
      category: "Templates",
      price: "free",
      sort: "alphabetical",
      page: 4,
    });

    expect(parseMarketplaceFilters({
      q: "q".repeat(120),
      type: "unknown",
      price: "unknown",
      sort: "unknown",
      page: "100001",
    })).toEqual({
      query: "q".repeat(100),
      productType: "all",
      category: "",
      price: "all",
      sort: "recent",
      page: 1,
    });
  });

  it("ignores ambiguous repeated parameters", () => {
    expect(parseMarketplaceFilters({
      q: ["first", "second"],
      type: ["digital", "course"],
      page: ["2", "3"],
    })).toEqual({
      query: "",
      productType: "all",
      category: "",
      price: "all",
      sort: "recent",
      page: 1,
    });
  });

  it("builds stable links without default filters", () => {
    const filters = parseMarketplaceFilters({
      q: "Canva templates",
      type: "digital",
      category: "Design & Art",
      price: "paid",
      sort: "price_low",
      page: "2",
    });

    expect(marketplaceHref(filters)).toBe(
      "/marketplace?q=Canva+templates&type=digital&category=Design+%26+Art&price=paid&sort=price_low&page=2",
    );
    expect(marketplaceHref(parseMarketplaceFilters({}))).toBe("/marketplace");
  });

  it("treats filtered and paginated pages as non-default", () => {
    expect(hasMarketplaceFilters(parseMarketplaceFilters({}))).toBe(false);
    expect(hasMarketplaceFilters(parseMarketplaceFilters({ q: "guides" }))).toBe(true);
    expect(hasMarketplaceFilters(parseMarketplaceFilters({ page: "2" }))).toBe(true);
  });
});
