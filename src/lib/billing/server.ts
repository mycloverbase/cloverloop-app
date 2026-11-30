import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { creatorAgreementIsAccepted } from "@/lib/account/creator-agreement-consent";
import { getProBillingConfig, isProBillingEnabled, type ProBillingConfig } from "@/lib/billing/config";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

export function billingJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" },
  });
}

export type BillingRequestContext = {
  user: User;
  supabase: SupabaseClient;
  admin: AdminClient;
  config: ProBillingConfig;
};

/**
 * Signed-in creator with an accepted Creator Agreement, billing configured for the current
 * Razorpay mode, and within the per-creator request limit.
 */
export async function requireBillingRequest(
  rateLimitKey: string,
  maxRequests: number,
): Promise<BillingRequestContext | NextResponse> {
  if (!isProBillingEnabled()) {
    return billingJson({ error: "Pro Creator subscriptions are not available yet." }, 503);
  }
  const config = getProBillingConfig();
  const admin = createSupabaseAdminClient();
  const supabase = await createSupabaseServerClient();
  if (!config || !admin || !supabase) {
    return billingJson({ error: "Pro Creator billing is not configured." }, 503);
  }
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return billingJson({ error: "Please sign in again to continue." }, 401);
  if (!(await creatorAgreementIsAccepted(supabase))) {
    return billingJson({ error: "Accept the Creator Agreement before managing your plan." }, 403);
  }
  try {
    const allowed = await checkFreeProductRateLimit(admin, [{ key: `${rateLimitKey}:${user.id}`, maxRequests }]);
    if (!allowed) return billingJson({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  } catch {
    return billingJson({ error: "Billing is temporarily unavailable." }, 503);
  }
  return { user, supabase, admin, config };
}

export async function getCurrentSubscriptionRecord(
  admin: AdminClient,
  creatorId: string,
  environment: ProBillingConfig["environment"],
): Promise<{ provider_subscription_id: string; status: string; cancel_at_period_end: boolean } | null> {
  const { data, error } = await admin.rpc("get_creator_subscription_for_billing", {
    p_creator_id: creatorId,
    p_environment: environment,
  });
  if (error) {
    console.error("The creator's Pro subscription could not be loaded.", { code: error.code });
    throw new Error("subscription_lookup_failed");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  return typeof row.provider_subscription_id === "string" && typeof row.status === "string"
    ? {
        provider_subscription_id: row.provider_subscription_id,
        status: row.status,
        cancel_at_period_end: row.cancel_at_period_end === true,
      }
    : null;
}
