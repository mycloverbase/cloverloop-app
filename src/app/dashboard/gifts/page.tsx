import type { Metadata } from "next";
import { GiftsReceived } from "@/components/cheers/gifts-received";
import { requireCreatorContext } from "@/lib/account/server";
import { GIFTS_PAGE_SIZE, giftDateRange, parseGiftFilters, parseGiftsView } from "@/lib/cheers/dashboard";
import { getRazorpayCheckoutConnectionStatus } from "@/lib/razorpay/checkout";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";

export const metadata: Metadata = {
  title: "Gifts Received | CloverLoop creator dashboard",
  robots: { index: false, follow: false },
};

export default async function GiftsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseGiftFilters(await searchParams);
  const { supabase, user } = await requireCreatorContext();
  const environment = getRazorpayOAuthMode();
  const range = giftDateRange(filters);

  const [settings, gifts, storefront, connectionStatus] = await Promise.all([
    supabase.rpc("get_my_cheer_settings"),
    environment
      ? supabase.rpc("get_my_cheers", {
          p_environment: environment,
          p_status: filters.status,
          p_from: range.from,
          p_to: range.to,
          p_limit: GIFTS_PAGE_SIZE,
          p_offset: (filters.page - 1) * GIFTS_PAGE_SIZE,
        })
      : Promise.resolve({ data: null, error: null }),
    supabase.from("creator_storefronts").select("username,status").eq("user_id", user.id).maybeSingle(),
    environment ? getRazorpayCheckoutConnectionStatus(user.id, environment) : Promise.resolve("unavailable"),
  ]);
  if (settings.error || gifts.error) {
    console.error("Could not load the creator's gifts.", { code: settings.error?.code ?? gifts.error?.code });
    throw new Error("Your gifts could not be loaded. Please try again.");
  }
  const settingsRow = (settings.data ?? {}) as Record<string, unknown>;
  const store = storefront.data;

  return (
    <GiftsReceived
      isPro={settingsRow.is_pro === true}
      enabled={settingsRow.cheers_enabled === true}
      paymentsReady={connectionStatus === "connected"}
      storefrontUrl={store?.status === "published" && store.username ? `/${encodeURIComponent(store.username)}` : null}
      view={parseGiftsView(gifts.data)}
      filters={filters}
      environment={environment}
    />
  );
}
