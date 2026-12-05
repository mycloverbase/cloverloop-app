import type { PublishedStorefrontProductDisplay } from "@/lib/storefront/types";

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function relevanceScore(
  product: PublishedStorefrontProductDisplay,
  currentProduct: Pick<PublishedStorefrontProductDisplay, "category" | "subcategory">,
): number {
  if (normalized(product.category) !== normalized(currentProduct.category)) return 0;
  return normalized(product.subcategory) === normalized(currentProduct.subcategory) ? 2 : 1;
}

export function selectMoreFromCreatorProducts(
  products: PublishedStorefrontProductDisplay[],
  currentProduct: Pick<PublishedStorefrontProductDisplay, "id" | "category" | "subcategory">,
): PublishedStorefrontProductDisplay[] {
  const otherProducts = products.filter((product) => product.id !== currentProduct.id);
  const featuredProducts = otherProducts
    .filter((product) => product.isFeatured)
    .sort((first, second) => first.name.localeCompare(second.name));
  const similarProducts = otherProducts
    .filter((product) => !product.isFeatured)
    .sort((first, second) => {
      const relevanceOrder =
        relevanceScore(second, currentProduct) - relevanceScore(first, currentProduct);
      return relevanceOrder || first.name.localeCompare(second.name);
    });

  return [...featuredProducts, ...similarProducts].slice(0, 4);
}
