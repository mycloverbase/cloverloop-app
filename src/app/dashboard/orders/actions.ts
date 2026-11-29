"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { resendOutcomeFromError, type ResendOutcome } from "@/lib/orders/creator-orders";
import { processRazorpayPurchaseEmailQueue } from "@/lib/razorpay/purchase-email";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Re-sends the consolidated purchase email for one of the creator's paid orders. The database
 * function checks ownership, rate limits (3 per 24 hours), records an audit entry and queues a new
 * delivery; links keep their original expiry and download limits, and no payment is created.
 */
export async function resendOrderDownloadLinksAction(formData: FormData) {
  const orderId = formData.get("order_id");
  if (typeof orderId !== "string" || !uuidPattern.test(orderId)) redirect("/dashboard/orders");
  const detailPath = `/dashboard/orders/${orderId}`;

  const supabase = await createSupabaseServerClient();
  if (!supabase) redirect(`${detailPath}?resend=failed`);

  const { error } = await supabase.rpc("request_my_order_download_links_resend", { p_order_id: orderId });
  let outcome: ResendOutcome;
  if (error) {
    outcome = resendOutcomeFromError(error);
    if (outcome === "failed") console.error("Order download links could not be queued.", { code: error.code });
  } else {
    outcome = "queued";
    const admin = createSupabaseAdminClient();
    if (admin) {
      try {
        const result = await processRazorpayPurchaseEmailQueue(admin, orderId, 1);
        if (result.accepted > 0) outcome = "sent";
      } catch {
        // The delivery stays queued; the scheduled email job retries it.
        console.error("Resent order email could not be delivered immediately.");
      }
    }
  }

  revalidatePath(detailPath);
  redirect(`${detailPath}?resend=${outcome}`);
}
