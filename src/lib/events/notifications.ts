import "server-only";
import { createHmac } from "node:crypto";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/site";
import { formatInZone, timezoneLabel } from "@/lib/events/time";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

export type BookingNotification = {
  notification_id: string;
  kind: string;
  generation: number;
  booking_id: string;
  booking_reference: string;
  checkout_token_hash: string;
  booking_type: "event" | "service";
  booking_status: string;
  refund_status: string;
  customer_name: string;
  customer_email: string;
  creator_email: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  amount_paise: number;
  title: string;
  format: "online" | "in_person";
  venue: string | null;
  meeting_url: string | null;
  meeting_setup_status: string;
  cancellation_policy: string | null;
  cancellation_reason: string | null;
  storefront_name: string;
  storefront_username: string;
  contact_email: string | null;
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character] ?? character
  ));
}

function manageUrl(job: BookingNotification): string | null {
  const secret = process.env.BOOKING_LINK_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret) < 32) return null;
  const token = createHmac("sha256", secret).update(`booking-access:${job.checkout_token_hash}`).digest("base64url");
  const url = new URL("/bookings/manage", SITE_URL);
  url.hash = new URLSearchParams({ ref: job.booking_reference, token }).toString();
  return url.toString();
}

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

/** Builds the email for one notification. Customer emails never include links before confirmation. */
export function buildBookingEmail(job: BookingNotification): { to: string; subject: string; html: string; text: string } | null {
  const toCustomer = job.kind.endsWith("_customer");
  const to = toCustomer ? job.customer_email : job.creator_email;
  if (!to) return null;
  const when = `${formatInZone(job.starts_at, job.timezone, { dateStyle: "full", timeStyle: "short" })} – ${formatInZone(job.ends_at, job.timezone, { timeStyle: "short", dateStyle: undefined })}`;
  const zone = timezoneLabel(job.timezone, new Date(job.starts_at));
  const confirmed = job.booking_status === "confirmed";
  const where = job.format === "in_person"
    ? (job.venue ? `In person: ${job.venue}` : "In person (details from the creator)")
    : confirmed && job.meeting_url
      ? `Online: ${job.meeting_url}`
      : "Online. The meeting link will follow in a separate email.";
  const link = toCustomer ? manageUrl(job) : new URL(`/dashboard/events/bookings/${job.booking_id}`, SITE_URL).toString();
  const support = job.contact_email ?? process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() ?? "info@cloverloop.in";

  const copy: Record<string, { subject: string; intro: string }> = {
    confirmation_customer: { subject: `Booking confirmed: ${job.title}`, intro: `Your booking with ${job.storefront_name} is confirmed.` },
    confirmation_creator: { subject: `New booking: ${job.title} (${job.booking_reference})`, intro: `${job.customer_name} booked ${job.title} and paid ${money(job.amount_paise)}.` },
    cancellation_customer: {
      subject: `Booking cancelled: ${job.title}`,
      intro: job.refund_status === "required"
        ? `Your booking has been cancelled. ${job.storefront_name} will refund your payment according to their cancellation policy.`
        : "Your booking has been cancelled.",
    },
    cancellation_creator: { subject: `Booking cancelled: ${job.title} (${job.booking_reference})`, intro: `The booking by ${job.customer_name} was cancelled.${job.refund_status === "required" ? ` A refund of ${money(job.amount_paise)} may be due under your policy: issue it from your Razorpay dashboard, then mark it refunded in CloverLoop.` : ""}` },
    reschedule_customer: { subject: `Booking moved: ${job.title}`, intro: `Your booking with ${job.storefront_name} has a new time.` },
    reschedule_creator: { subject: `Booking moved: ${job.title} (${job.booking_reference})`, intro: `The booking by ${job.customer_name} has a new time.` },
    refund_required_creator: { subject: `Refund needed: ${job.booking_reference}`, intro: `A payment of ${money(job.amount_paise)} from ${job.customer_name} arrived after the place was no longer available, so the booking wasn't confirmed. Please refund it from your Razorpay dashboard and mark it refunded in CloverLoop.` },
    meeting_failed_creator: { subject: `Meeting link needed: ${job.booking_reference}`, intro: `We couldn't create a Google Meet link for ${job.customer_name}'s session. The booking is confirmed. Open the booking to retry, or add a meeting link to the service and resend.` },
  };
  const content = copy[job.kind];
  if (!content) return null;

  const lines: [string, string][] = [
    ["Booking reference", job.booking_reference],
    [job.booking_type === "event" ? "Event" : "Session", job.title],
    ["Date and time", when],
    ["Time zone", zone],
    ["Where", where],
    ...(toCustomer ? [] : [["Customer", `${job.customer_name} <${job.customer_email}>`] as [string, string]]),
    ...(job.cancellation_reason && job.kind.startsWith("cancellation") ? [["Reason", job.cancellation_reason] as [string, string]] : []),
  ];
  const policy = toCustomer && job.cancellation_policy && job.kind !== "cancellation_customer"
    ? `Cancellation policy: ${job.cancellation_policy}`
    : null;
  const action = toCustomer
    ? (link && job.kind !== "cancellation_customer" ? { href: link, label: "Manage or cancel your booking" } : null)
    : { href: link ?? SITE_URL, label: "Open the booking" };

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(content.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f1e4;font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#14382b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f1e4"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%">
<tr><td style="padding:0 4px 22px"><a href="https://cloverloop.in" style="text-decoration:none;color:#1b4332;font-size:24px;font-weight:700">CloverLoop</a></td></tr>
<tr><td bgcolor="#fbfaf5" style="background:#fbfaf5;border:1px solid #d3dbc8;border-top:4px solid #a8c5a0;border-radius:14px;padding:30px 34px">
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25;font-weight:600">${escapeHtml(content.subject)}</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.55">${toCustomer ? `Hi ${escapeHtml(job.customer_name)}, ` : ""}${escapeHtml(content.intro)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;border-top:1px solid #e3e8dc">
${lines.map(([label, value]) => `<tr><td style="padding:9px 0;border-bottom:1px solid #e3e8dc;font-size:13px;color:#4f6157;width:38%;vertical-align:top">${escapeHtml(label)}</td><td style="padding:9px 0;border-bottom:1px solid #e3e8dc;font-size:14px;font-weight:600;overflow-wrap:anywhere">${escapeHtml(value)}</td></tr>`).join("")}
</table>
${policy ? `<p style="margin:0 0 18px;font-size:13px;line-height:1.55;color:#4f6157">${escapeHtml(policy)}</p>` : ""}
${action ? `<a href="${escapeHtml(action.href)}" style="display:inline-block;padding:12px 20px;border-radius:9px;background:#1b4332;color:#f3f1e4;font-size:15px;font-weight:600;text-decoration:none">${escapeHtml(action.label)}</a>` : ""}
<p style="margin:22px 0 0;font-size:13px;line-height:1.6;color:#4f6157">Questions? Contact <a href="mailto:${escapeHtml(support)}" style="color:#1b4332">${escapeHtml(support)}</a>.<br>The CloverLoop team</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    toCustomer ? `Hi ${job.customer_name},` : "",
    content.intro,
    "",
    ...lines.map(([label, value]) => `${label}: ${value}`),
    ...(policy ? ["", policy] : []),
    ...(action ? ["", `${action.label}: ${action.href}`] : []),
    "",
    `Questions? Contact ${support}.`,
    "The CloverLoop team",
  ].filter((line, index) => index !== 0 || line).join("\n");
  return { to, subject: content.subject.replace(/[\r\n\t]+/g, " ").slice(0, 200), html, text };
}

export async function processBookingNotifications(admin: AdminClient, batchSize = 10) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) return { claimed: 0, sent: 0, failed: 0 };
  const { data, error } = await admin.rpc("claim_booking_notifications", { p_batch_size: batchSize });
  if (error || !Array.isArray(data)) return { claimed: 0, sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  for (const job of data as BookingNotification[]) {
    const email = buildBookingEmail(job);
    let ok = false;
    if (email) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `booking-${job.notification_id}`,
          },
          body: JSON.stringify({
            from,
            to: [email.to],
            reply_to: job.kind.endsWith("_customer") ? (job.contact_email ?? undefined) : job.customer_email,
            subject: email.subject,
            html: email.html,
            text: email.text,
            tags: [{ name: "cloverloop_booking_id", value: job.booking_id }],
          }),
        });
        ok = response.ok;
      } catch {
        ok = false;
      }
    } else {
      ok = true; // Nothing to send (e.g. creator has no email): don't retry forever.
    }
    await admin.rpc("finish_booking_notification", { p_notification_id: job.notification_id, p_sent: ok });
    if (ok) sent += 1;
    else failed += 1;
  }
  return { claimed: data.length, sent, failed };
}
