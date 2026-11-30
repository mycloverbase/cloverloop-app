"use server";

import { revalidatePath } from "next/cache";
import { creatorAgreementIsAccepted } from "@/lib/account/creator-agreement-consent";
import type { ActionResult } from "@/lib/account/types";
import { getProBillingConfig, isProBillingEnabled } from "@/lib/billing/config";
import { applySubscription, cancelProSubscription } from "@/lib/billing/razorpay-billing";
import { getCurrentSubscriptionRecord } from "@/lib/billing/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Cancels the creator's Pro Creator subscription. A paid subscription stays active until the end
 * of the period already paid for, then the account returns to its base plan; an unpaid checkout
 * is cancelled immediately. No refund is issued.
 */
export async function cancelProSubscriptionAction(): Promise<ActionResult> {
  const config = getProBillingConfig();
  const admin = createSupabaseAdminClient();
  const supabase = await createSupabaseServerClient();
  if (!isProBillingEnabled() || !config || !admin || !supabase) {
    return { ok: false, message: "Billing is temporarily unavailable. Please try again later." };
  }
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { ok: false, message: "Please sign in again to continue." };
  if (!(await creatorAgreementIsAccepted(supabase))) {
    return { ok: false, message: "Accept the Creator Agreement before managing your plan." };
  }

  try {
    const current = await getCurrentSubscriptionRecord(admin, user.id, config.environment);
    if (!current || !["pending", "active", "past_due"].includes(current.status)) {
      return { ok: false, message: "You don't have an active Pro Creator subscription." };
    }
    if (current.cancel_at_period_end) {
      return { ok: true, message: "Your subscription is already set to end at the close of the current period." };
    }
    const atCycleEnd = current.status !== "pending";
    const subscription = await cancelProSubscription(config, current.provider_subscription_id, atCycleEnd);
    if (atCycleEnd) {
      const { error: markError } = await admin.rpc("mark_creator_subscription_cancel_requested", {
        p_creator_id: user.id,
        p_environment: config.environment,
        p_provider_subscription_id: current.provider_subscription_id,
      });
      if (markError) console.error("A Pro cancellation request could not be recorded.", { code: markError.code });
    }
    await applySubscription(admin, config, subscription);
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/billing");
    return {
      ok: true,
      message: atCycleEnd
        ? "Your Pro Creator subscription will end at the close of the current billing period. You won't be charged again."
        : "Your unfinished Pro Creator checkout was cancelled.",
    };
  } catch {
    return { ok: false, message: "Your subscription could not be cancelled right now. Please try again shortly." };
  }
}
