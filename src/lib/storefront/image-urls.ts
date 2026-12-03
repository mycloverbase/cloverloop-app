import type { createSupabasePublicClient } from "@/lib/supabase/public";

type StorefrontSupabaseClient = NonNullable<ReturnType<typeof createSupabasePublicClient>>;

export function storefrontImageUrl(
  supabase: StorefrontSupabaseClient,
  path: string | null,
): string | null {
  if (!path) return null;
  return supabase.storage.from("storefront-assets").getPublicUrl(path).data.publicUrl;
}

export function storefrontProfileImageUrl(
  supabase: StorefrontSupabaseClient,
  path: string | null,
): string | null {
  if (!path) return null;
  if (!/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp)$/i.test(path)) {
    throw new Error("The storefront profile image path returned by Supabase is invalid.");
  }
  return storefrontImageUrl(supabase, path);
}
