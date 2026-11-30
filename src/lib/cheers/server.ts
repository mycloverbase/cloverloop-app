import "server-only";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { verifyCreatorPayment } from "@/lib/payments/creator-payments";
import type { RazorpayCheckoutConnection } from "@/lib/razorpay/checkout";
import { SITE_URL } from "@/lib/site";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

export type CheerPaymentResult = "paid" | "pending" | "mismatch";

export type CheerRecord = {
  id: string;
  amount_paise: number;
  currency: string;
  razorpay_order_id: string | null;
  razorpay_account_id: string;
  payment_status: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a published storefront currently offers Send a Cheer (Pro + switched on). */
export async function getStorefrontCheersEnabled(username: string): Promise<boolean> {
  const supabase = createSupabasePublicClient();
  if (!supabase) return false;
  const { data, error } = await supabase.rpc("get_storefront_cheer_settings", { p_username: username });
  if (error) {
    console.error("Storefront gift settings could not be loaded.", { code: error.code });
    return false;
  }
  return isRecord(data) && data.enabled === true;
}

/** Verifies a gift payment with Razorpay and records it; safe to call repeatedly. */
export async function confirmCheerPayment(
  admin: AdminClient,
  connection: RazorpayCheckoutConnection,
  environment: "test" | "live",
  cheer: CheerRecord,
  paymentId: string,
): Promise<CheerPaymentResult> {
  if (!cheer.razorpay_order_id) return "pending";
  const check = await verifyCreatorPayment(connection, {
    razorpayOrderId: cheer.razorpay_order_id,
    paymentId,
    amountPaise: cheer.amount_paise,
    currency: cheer.currency,
    receipt: cheer.id,
    accountId: cheer.razorpay_account_id,
  });
  if (check !== "captured") return check;
  const { error } = await admin.rpc("record_cheer_payment", {
    p_cheer_id: cheer.id,
    p_environment: environment,
    p_razorpay_order_id: cheer.razorpay_order_id,
    p_payment_id: paymentId,
    p_amount_paise: cheer.amount_paise,
    p_currency: cheer.currency,
  });
  if (error) {
    console.error("A gift payment could not be recorded.", { code: error.code });
    if (error.code === "22023" || error.code === "P0002") return "mismatch";
    throw new Error("cheer_record_failed");
  }
  await processCheerConfirmationEmails(admin, cheer.id, 1).catch(() => undefined);
  return "paid";
}

/** Webhook path: a captured payment whose Razorpay order belongs to a gift. */
export async function processCheerWebhookPayment(
  admin: AdminClient,
  connection: RazorpayCheckoutConnection,
  claim: { creator_id: string; environment: "test" | "live"; razorpay_order_id: string; razorpay_payment_id: string },
): Promise<"processed" | "ignored" | "failed" | "not_found"> {
  const { data, error } = await admin.rpc("find_cheer_by_razorpay_order", {
    p_creator_id: claim.creator_id,
    p_environment: claim.environment,
    p_razorpay_order_id: claim.razorpay_order_id,
  });
  if (error) return "failed";
  if (!isRecord(data) || typeof data.cheer_id !== "string") return "not_found";
  const result = await confirmCheerPayment(admin, connection, claim.environment, {
    id: data.cheer_id,
    amount_paise: Number(data.amount_paise),
    currency: String(data.currency),
    razorpay_order_id: claim.razorpay_order_id,
    razorpay_account_id: String(data.razorpay_account_id),
    payment_status: String(data.payment_status),
  }, claim.razorpay_payment_id);
  return result === "paid" ? "processed" : result === "mismatch" ? "ignored" : "failed";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character] ?? character
  ));
}

type CheerEmailJob = {
  cheer_id: string;
  sender_email: string;
  sender_name: string | null;
  is_anonymous: boolean;
  amount_paise: number;
  currency: string;
  message: string | null;
  storefront_name: string;
  storefront_username: string;
};

export function getCheerConfirmationEmail(job: CheerEmailJob) {
  const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: job.currency }).format(job.amount_paise / 100);
  const creator = job.storefront_name.trim();
  const greeting = job.sender_name?.trim() || "there";
  const storeUrl = new URL(`/${encodeURIComponent(job.storefront_username)}`, SITE_URL).toString();
  const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || "info@cloverloop.in";
  const subject = `Your ${amount} cheer for ${creator.replace(/[\r\n\t]+/g, " ").slice(0, 80)} was received ✨`;
  const anonymityNote = job.is_anonymous
    ? "You sent it anonymously, so the creator sees it as from “Anonymous”."
    : "The creator can see your name and message in their dashboard.";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f1e4;font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#14382b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f1e4"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%">
<tr><td style="padding:0 4px 22px"><a href="https://cloverloop.in" style="text-decoration:none;color:#1b4332;font-size:24px;font-weight:700">CloverLoop</a></td></tr>
<tr><td bgcolor="#fbfaf5" style="background:#fbfaf5;border:1px solid #d3dbc8;border-top:4px solid #a8c5a0;border-radius:14px;padding:32px 36px">
<h1 style="margin:0 0 16px;font-size:28px;line-height:1.2;font-weight:600">Thank you for the cheer ✨</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.55">Hi ${escapeHtml(greeting)},</p>
<p style="margin:0 0 14px;font-size:16px;line-height:1.55">Your <strong>${escapeHtml(amount)}</strong> cheer for <strong>${escapeHtml(creator)}</strong> has been paid. It goes straight to the creator.</p>
${job.message ? `<p style="margin:0 0 14px;padding:12px 14px;border-left:3px solid #a8c5a0;background:#f3f1e4;font-size:15px;line-height:1.55;white-space:pre-line">${escapeHtml(job.message)}</p>` : ""}
<p style="margin:0 0 18px;font-size:14px;line-height:1.55;color:#4f6157">${escapeHtml(anonymityNote)} This isn't a purchase, so there's nothing to download.</p>
<a href="${escapeHtml(storeUrl)}" style="display:inline-block;padding:12px 20px;border-radius:9px;background:#1b4332;color:#f3f1e4;font-size:15px;font-weight:600;text-decoration:none">Visit ${escapeHtml(creator)}</a>
<p style="margin:22px 0 0;font-size:13px;line-height:1.6;color:#4f6157">Questions? Contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#1b4332">${escapeHtml(supportEmail)}</a>.<br>The CloverLoop team</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    `Hi ${greeting},`,
    "",
    `Your ${amount} cheer for ${creator} has been paid. It goes straight to the creator.`,
    ...(job.message ? ["", `Your message: ${job.message}`] : []),
    "",
    anonymityNote,
    "This isn't a purchase, so there's nothing to download.",
    "",
    `Visit ${creator}: ${storeUrl}`,
    "",
    `Questions? Contact ${supportEmail}.`,
    "The CloverLoop team",
  ].join("\n");
  return { subject, html, text };
}

/** Sends pending sender confirmations (only for gifts where the sender gave an email). */
export async function processCheerConfirmationEmails(
  admin: AdminClient,
  cheerId: string | null = null,
  batchSize = 10,
): Promise<{ claimed: number; sent: number; failed: number }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) return { claimed: 0, sent: 0, failed: 0 };
  const { data, error } = await admin.rpc("claim_cheer_confirmation_emails", { p_cheer_id: cheerId, p_batch_size: batchSize });
  if (error || !Array.isArray(data)) {
    if (error) console.error("Gift confirmation emails could not be claimed.", { code: error.code });
    return { claimed: 0, sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;
  for (const row of data) {
    if (!isRecord(row) || typeof row.cheer_id !== "string" || typeof row.sender_email !== "string") continue;
    const job = row as unknown as CheerEmailJob;
    const email = getCheerConfirmationEmail(job);
    let ok = false;
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `cheer-${job.cheer_id}`,
        },
        body: JSON.stringify({
          from,
          to: [job.sender_email],
          reply_to: process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || "info@cloverloop.in",
          subject: email.subject,
          html: email.html,
          text: email.text,
          tags: [{ name: "cloverloop_cheer_id", value: job.cheer_id }],
        }),
      });
      ok = response.ok;
    } catch {
      ok = false;
    }
    await admin.rpc("finish_cheer_confirmation_email", { p_cheer_id: job.cheer_id, p_sent: ok });
    if (ok) sent += 1;
    else failed += 1;
  }
  return { claimed: data.length, sent, failed };
}
