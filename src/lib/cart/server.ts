import "server-only";
import {
  getPublishedStorefrontRazorpayConnectionStatus,
  isRazorpayCheckoutEnabled,
  isRazorpayPartnerWebhookFulfillmentEnabled,
} from "@/lib/razorpay/checkout";
import { isRazorpayPurchaseEmailDeliveryConfigured } from "@/lib/razorpay/purchase-email";

export function isPaidCheckoutConfigured(): boolean {
  return (
    isRazorpayCheckoutEnabled() &&
    isRazorpayPartnerWebhookFulfillmentEnabled() &&
    isRazorpayPurchaseEmailDeliveryConfigured()
  );
}

/** Whether buyers can pay this storefront, and whether the reason is the creator's missing Razorpay connection. */
export async function getStorefrontCheckoutAvailability(username: string): Promise<{
  enabled: boolean;
  creatorPaymentNotConfigured: boolean;
}> {
  if (!isPaidCheckoutConfigured()) return { enabled: false, creatorPaymentNotConfigured: false };
  const status = await getPublishedStorefrontRazorpayConnectionStatus(username);
  return { enabled: status === "connected", creatorPaymentNotConfigured: status === "not_connected" };
}

export function getSupportEmail(): string | null {
  return process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || null;
}
