import type { Metadata } from "next";
import { ProBilling } from "@/components/billing/pro-billing";
import { getMyPlanEntitlements } from "@/lib/account/entitlements";
import { requireCreatorContext } from "@/lib/account/server";
import { getProBillingConfig, isProBillingEnabled } from "@/lib/billing/config";
import { fetchProPlan } from "@/lib/billing/razorpay-billing";
import { parseProBillingState } from "@/lib/billing/subscription-view";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Billing | CloverLoop creator dashboard",
  robots: { index: false, follow: false },
};

export default async function BillingPage() {
  const { supabase, user } = await requireCreatorContext();
  const environment = getRazorpayOAuthMode();
  const config = isProBillingEnabled() ? getProBillingConfig(environment) : null;

  const [entitlements, plan, billing] = await Promise.all([
    getMyPlanEntitlements(supabase),
    config ? fetchProPlan(config) : Promise.resolve(null),
    environment
      ? supabase.rpc("get_my_pro_subscription", { p_environment: environment })
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (billing.error) {
    console.error("Could not load the creator's Pro subscription.", { code: billing.error.code });
    throw new Error("Your billing details could not be loaded. Please try again.");
  }

  // Creators connected through the 4% Razorpay application must reconnect after upgrading.
  let reconnectRequired = false;
  const admin = createSupabaseAdminClient();
  if (admin && environment && entitlements.plan !== "pro_creator") {
    const { data: connection } = await admin
      .from("creator_razorpay_connections")
      .select("application_key,connection_status")
      .eq("creator_id", user.id)
      .eq("environment", environment)
      .maybeSingle();
    reconnectRequired = connection?.application_key === "FOUR_PERCENT" &&
      ["connected", "reconnect_required"].includes(connection.connection_status);
  }

  const price = plan
    ? new Intl.NumberFormat("en-IN", { style: "currency", currency: plan.currency }).format(plan.amountPaise / 100)
    : null;

  return (
    <ProBilling
      environment={environment}
      available={Boolean(config && plan)}
      price={price}
      currentPlan={entitlements.plan}
      platformFee={entitlements.platformFeePercentage}
      state={parseProBillingState(billing.data)}
      reconnectRequired={reconnectRequired}
    />
  );
}
