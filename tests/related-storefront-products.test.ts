import { describe, expect, it } from "vitest";
import { selectMoreFromCreatorProducts } from "@/lib/storefront/related-products";
import type { PublishedStorefrontProductDisplay } from "@/lib/storefront/types";

function product(
  id: string,
  category: string,
  subcategory: string,
  isFeatured = false,
): PublishedStorefrontProductDisplay {
  return {
    id,
    slug: id,
    name: id,
    description: "",
    category,
    subcategory,
    productType: "digital",
    isFree: false,
    pricePaise: 100,
    coverImageUrl: null,
    media: [],
    isFeatured,
  };
}

describe("selectMoreFromCreatorProducts", () => {
  it("excludes the current product, puts featured products first, and caps at four", () => {
    const current = product("current", "Music", "Presets");
    const products = [
      current,
      product("featured-b", "Education", "Courses", true),
      product("featured-a", "Music", "Presets", true),
      product("matching", "Music", "Presets"),
      product("same-category", "Music", "Loops"),
      product("other-a", "Lifestyle", "Planners"),
      product("other-b", "Technology", "Ebooks"),
    ];

    expect(selectMoreFromCreatorProducts(products, current).map(({ id }) => id)).toEqual([
      "featured-a",
      "featured-b",
      "matching",
      "same-category",
    ]);
    expect(
      selectMoreFromCreatorProducts(products, product("different-current", "Lifestyle", "Planners"))
        .slice(0, 2)
        .map(({ id }) => id),
    ).toEqual(["featured-a", "featured-b"]);
  });

  it("prioritizes subcategory and category matches when no products are featured", () => {
    const current = product("current", "Music", "Presets");
    const products = [
      product("other-category", "Education", "Courses"),
      product("same-category", "Music", "Loops"),
      product("same-subcategory", "Music", "Presets"),
    ];

    expect(selectMoreFromCreatorProducts(products, current).map(({ id }) => id)).toEqual([
      "same-subcategory",
      "same-category",
      "other-category",
    ]);
  });

  it("returns no products when the current product is the creator's only listing", () => {
    const current = product("current", "Music", "Presets");
    expect(selectMoreFromCreatorProducts([current], current)).toEqual([]);
  });
});
