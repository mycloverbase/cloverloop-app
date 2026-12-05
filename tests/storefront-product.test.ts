import { describe, expect, it, vi } from "vitest";
import { DEFAULT_STOREFRONT_CUSTOMIZATION } from "@/lib/storefront/types";
import { getPublishedStorefront, getPublishedStorefrontProduct } from "@/lib/storefront/server";

const productId = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const productRow = {
  id: productId,
  slug: "digital-marketing-guide",
  name: "Digital Marketing Guide",
  description: "A practical creator guide.",
  category: "Education",
  subcategory: "Learning Resources",
  product_type: "digital",
  is_free: false,
  price_paise: 29900,
  is_featured: false,
  cover_image_path: "creator/cover.webp",
  file_name: "guide.pdf",
  file_size: "2048",
  file_mime_type: "application/pdf",
};

function makeSupabase(options: {
  product?: Record<string, unknown> | null;
  products?: Record<string, unknown>[];
  storefront?: boolean;
  profileImagePath?: string | null;
} = {}) {
  const productSelections: string[] = [];
  const storageBuckets: string[] = [];
  const rows = new Map<string, Record<string, unknown> | null>([
    ["published_storefronts", options.storefront === false ? null : {
      store_name: "Test Creator",
      username: "test-creator",
      description: "Creator storefront.",
      profile_image_path: options.profileImagePath ?? null,
      banner_image_path: null,
      theme: "minimal",
      customization: DEFAULT_STOREFRONT_CUSTOMIZATION,
      published_at: "2026-01-01T00:00:00Z",
    }],
    ["published_storefront_products", options.product === undefined ? productRow : options.product],
  ]);
  const client = {
    from: vi.fn((table: string) => {
      const filters = new Map<string, unknown>();
      const builder = {
        select: vi.fn((selection: string) => {
          if (table === "published_storefront_products") productSelections.push(selection);
          return builder;
        }),
        eq: vi.fn((key: string, value: unknown) => {
          filters.set(key, value);
          return builder;
        }),
        maybeSingle: vi.fn(async () => {
          const row = rows.get(table) ?? null;
          if (
            table === "published_storefront_products" &&
            row &&
            filters.has("id") &&
            filters.get("id") !== row.id
          ) return { data: null, error: null };
          if (
            table === "published_storefront_products" &&
            row &&
            filters.has("slug") &&
            filters.get("slug") !== row.slug
          ) return { data: null, error: null };
          return { data: row, error: null };
        }),
        order: vi.fn(async () => ({
          data: table === "published_storefront_products" ? options.products ?? [] : [],
          error: null,
        })),
      };
      return builder;
    }),
    storage: {
      from: vi.fn((bucket: string) => {
        storageBuckets.push(bucket);
        return {
        getPublicUrl: vi.fn((path: string) => ({
          data: { publicUrl: `https://storage.example.test/${bucket}/${path}` },
        })),
        };
      }),
    },
  };
  return { client, productSelections, storageBuckets };
}

describe("published storefront profile image URLs", () => {
  it("uses a stable public storefront asset URL for shared creator avatars", async () => {
    const avatarPath = "320f03e0-472b-4d61-9a52-f330db41f1ba/9a72ce31-50ad-4acf-b857-fd3c4f8d8895.webp";
    const { client, storageBuckets } = makeSupabase({ profileImagePath: avatarPath });

    const result = await getPublishedStorefront(client as never, "test-creator");

    expect(result?.profileImageUrl).toBe(`https://storage.example.test/storefront-assets/${avatarPath}`);
    expect(storageBuckets).toContain("storefront-assets");
    expect(storageBuckets).not.toContain("creator-avatars");
  });

  it("includes featured status for each published storefront product", async () => {
    const featuredProduct = { ...productRow, is_featured: true };
    const { client } = makeSupabase({ products: [featuredProduct] });

    const result = await getPublishedStorefront(client as never, "test-creator");

    expect(result?.products).toMatchObject([
      { id: productId, isFeatured: true },
    ]);
  });
});

describe("published storefront product lookup", () => {
  it("returns public details and safe file metadata for an active published product", async () => {
    const { client, productSelections } = makeSupabase();
    const result = await getPublishedStorefrontProduct(client as never, "test-creator", productId);

    expect(result?.storefront.store_name).toBe("Test Creator");
    expect(result?.product).toMatchObject({
      id: productId,
      slug: "digital-marketing-guide",
      pricePaise: 29900,
      isFeatured: false,
      subcategory: "Learning Resources",
      fileName: "guide.pdf",
      fileSize: 2048,
      fileMimeType: "application/pdf",
      media: [],
      coverImageUrl: "https://storage.example.test/storefront-assets/creator/cover.webp",
    });
    expect(productSelections[productSelections.length - 1]).not.toContain("file_path");
  });

  it("parses the public gallery while preserving existing cover URLs", async () => {
    const imagePath = "8d04aeab-e1d0-41bd-a192-b435b17f3b3e.webp";
    const media = [
      { type: "image", path: imagePath, position: 1 },
      {
        type: "video",
        provider: "youtube",
        video_id: "abcdefghijk",
        original_url: "https://www.youtube.com/watch?v=abcdefghijk",
        position: 2,
      },
    ];
    const { client } = makeSupabase({ product: { ...productRow, media } });
    const result = await getPublishedStorefrontProduct(client as never, "test-creator", productId);

    expect(result?.product.media).toEqual([
      {
        type: "image",
        path: imagePath,
        url: `https://storage.example.test/storefront-assets/${imagePath}`,
        position: 1,
      },
      {
        type: "video",
        provider: "youtube",
        videoId: "abcdefghijk",
        originalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
        position: 2,
      },
    ]);
    expect(result?.product.coverImageUrl).toBe(
      "https://storage.example.test/storefront-assets/creator/cover.webp",
    );
  });

  it("loads a published product by its title-derived slug", async () => {
    const { client } = makeSupabase();

    const result = await getPublishedStorefrontProduct(
      client as never,
      "test-creator",
      "digital-marketing-guide",
    );

    expect(result?.product).toMatchObject({
      id: productId,
      slug: "digital-marketing-guide",
    });
  });

  it("does not return unpublished products or products from unpublished stores", async () => {
    const hiddenProduct = makeSupabase({ product: null });
    expect(
      await getPublishedStorefrontProduct(hiddenProduct.client as never, "test-creator", productId),
    ).toBeNull();
    const hiddenStore = makeSupabase({ storefront: false });
    expect(
      await getPublishedStorefrontProduct(hiddenStore.client as never, "test-creator", productId),
    ).toBeNull();
  });

  it("uses the default category when published data has a missing or blank category", async () => {
    for (const category of [null, "  "]) {
      const { client } = makeSupabase({ product: { ...productRow, category } });
      const result = await getPublishedStorefrontProduct(
        client as never,
        "test-creator",
        productId,
      );
      expect(result?.product.category).toBe("Other");
    }
  });

  it("uses the fallback subcategory when published data is missing or blank", async () => {
    for (const subcategory of [null, "  "]) {
      const { client } = makeSupabase({ product: { ...productRow, subcategory } });
      const result = await getPublishedStorefrontProduct(
        client as never,
        "test-creator",
        productId,
      );
      expect(result?.product.subcategory).toBe("Digital Downloads");
    }
  });

  it("rejects malformed product identifiers before querying Supabase", async () => {
    const { client } = makeSupabase();
    expect(await getPublishedStorefrontProduct(client as never, "test-creator", "not_a_slug")).toBeNull();
    expect(client.from).not.toHaveBeenCalled();
  });
});
