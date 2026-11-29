import type { Metadata } from "next";
import { CreatorOrders } from "@/components/orders/creator-orders";
import { requireCreatorContext } from "@/lib/account/server";
import {
  ORDER_PAGE_SIZE,
  orderDateRange,
  parseOrderFilters,
  parseOrderListRows,
} from "@/lib/orders/creator-orders";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";

export const metadata: Metadata = {
  title: "Orders | CloverLoop creator dashboard",
  robots: { index: false, follow: false },
};

export default async function CreatorOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseOrderFilters(await searchParams);
  const { supabase } = await requireCreatorContext();
  const environment = getRazorpayOAuthMode();
  if (!environment) {
    return <CreatorOrders orders={[]} total={0} filters={filters} environment={null} />;
  }

  const range = orderDateRange(filters);
  const { data, error } = await supabase.rpc("get_my_checkout_orders", {
    p_environment: environment,
    p_search: filters.search || null,
    p_status: filters.status,
    p_from: range.from,
    p_to: range.to,
    p_limit: ORDER_PAGE_SIZE,
    p_offset: (filters.page - 1) * ORDER_PAGE_SIZE,
  });
  if (error) {
    console.error("Could not load creator orders.", { code: error.code });
    throw new Error("Your orders could not be loaded. Please try again.");
  }
  const { orders, total } = parseOrderListRows(data);
  return <CreatorOrders orders={orders} total={total} filters={filters} environment={environment} />;
}
