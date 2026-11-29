import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CreatorOrderDetail } from "@/components/orders/creator-order-detail";
import { requireCreatorContext } from "@/lib/account/server";
import { RESEND_MESSAGES, parseOrderDetailRow, type ResendOutcome } from "@/lib/orders/creator-orders";

export const metadata: Metadata = {
  title: "Order | CloverLoop creator dashboard",
  robots: { index: false, follow: false },
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function CreatorOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ resend?: string | string[] }>;
}) {
  const [{ orderId }, { resend }] = await Promise.all([params, searchParams]);
  if (!uuidPattern.test(orderId)) notFound();
  const { supabase } = await requireCreatorContext();

  // The function only returns orders that belong to the signed-in creator.
  const { data, error } = await supabase.rpc("get_my_checkout_order", { p_order_id: orderId });
  if (error) {
    console.error("Could not load creator order.", { code: error.code });
    throw new Error("This order could not be loaded. Please try again.");
  }
  const order = parseOrderDetailRow(data);
  if (!order) notFound();

  const resendValue = Array.isArray(resend) ? resend[0] : resend;
  const outcome = resendValue && resendValue in RESEND_MESSAGES ? resendValue as ResendOutcome : undefined;
  return <CreatorOrderDetail order={order} resend={outcome} />;
}
