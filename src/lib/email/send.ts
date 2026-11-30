import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { SITE_URL } from "@/lib/site";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * CloverLoop email: every message is either transactional or marketing, and each category has
 * its own sending domain.
 *
 *   transactional  app.cloverloop.in   account, security, payment, delivery, gifts, bookings.
 *                                      Never depends on marketing consent.
 *   marketing      mail.cloverloop.in  newsletters, announcements, campaigns. Only to accounts
 *                                      with explicit consent that aren't unsubscribed or
 *                                      suppressed, checked before every send.
 *
 * Both go through Resend's HTTP API. Supabase Auth emails (verification, password reset) are
 * sent by Supabase itself through its SMTP settings; see PLATFORM_ENHANCEMENTS_DEPLOYMENT.md.
 */

export type EmailCategory = "transactional" | "marketing";

export const DEFAULT_TRANSACTIONAL_DOMAIN = "app.cloverloop.in";
export const DEFAULT_MARKETING_DOMAIN = "mail.cloverloop.in";

export type EmailFailure =
  | "not_configured"
  | "invalid_sender"
  | "wrong_sender_domain"
  | "invalid_recipient"
  | "no_consent"
  | "suppressed"
  | "network_error"
  | "http_error"
  | "invalid_response";

export type EmailSendResult =
  | { ok: true; id: string }
  | { ok: false; reason: EmailFailure; status?: number };

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Stable identifier for the template, used in the delivery log (e.g. "purchase_delivery"). */
  template: string;
  replyTo?: string | null;
  cc?: string[];
  idempotencyKey?: string;
  /** Abort the provider request after this many milliseconds. */
  timeoutMs?: number;
  tags?: { name: string; value: string }[];
  /** Base64-encoded attachments. */
  attachments?: { filename: string; content: string }[];
};

type LogClient = {
  from: (table: string) => { insert: (row: Record<string, unknown>) => PromiseLike<{ error: unknown }> };
};

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export type EmailOptions = {
  /** Service-role client used to write the delivery log. Defaults to a new one when configured. */
  log?: LogClient | null;
};

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function env(name: string): string | null {
  return process.env[name]?.trim() || null;
}

/** The domain of a sender such as `CloverLoop <support@app.cloverloop.in>`. */
export function emailAddressDomain(sender: string): string | null {
  const match = sender.match(/<([^<>]+)>\s*$/);
  const address = (match ? match[1] : sender).trim().toLowerCase();
  if (!EMAIL_PATTERN.test(address)) return null;
  return address.slice(address.lastIndexOf("@") + 1);
}

export function transactionalEmailDomain(): string {
  return (env("TRANSACTIONAL_EMAIL_DOMAIN") ?? DEFAULT_TRANSACTIONAL_DOMAIN).toLowerCase();
}

export function marketingEmailDomain(): string {
  return (env("MARKETING_EMAIL_DOMAIN") ?? DEFAULT_MARKETING_DOMAIN).toLowerCase();
}

/** Transactional sender. RESEND_FROM_EMAIL is the older name and still works. */
export function transactionalSender(): string | null {
  return env("TRANSACTIONAL_EMAIL_FROM") ?? env("RESEND_FROM_EMAIL");
}

export function marketingSender(): string | null {
  return env("MARKETING_EMAIL_FROM");
}

function apiKey(category: EmailCategory): string | null {
  return category === "marketing" ? env("RESEND_MARKETING_API_KEY") ?? env("RESEND_API_KEY") : env("RESEND_API_KEY");
}

/**
 * Keeps the two domains apart. Transactional mail must never use the marketing domain, and
 * marketing mail may only use the marketing domain.
 */
export function senderProblem(category: EmailCategory, sender: string | null): EmailFailure | null {
  if (!sender) return "not_configured";
  const domain = emailAddressDomain(sender);
  if (!domain) return "invalid_sender";
  const marketing = marketingEmailDomain();
  if (category === "transactional") return domain === marketing ? "wrong_sender_domain" : null;
  return domain === marketing && domain !== transactionalEmailDomain() ? null : "wrong_sender_domain";
}

export function isTransactionalEmailConfigured(): boolean {
  return Boolean(apiKey("transactional")) && senderProblem("transactional", transactionalSender()) === null;
}

export function isMarketingEmailConfigured(): boolean {
  return Boolean(apiKey("marketing") && unsubscribeSecret()) && senderProblem("marketing", marketingSender()) === null;
}

/** The failure codes the older per-feature senders stored, kept for existing delivery records. */
export function resendFailureCode(result: Extract<EmailSendResult, { ok: false }>): string {
  if (result.reason === "network_error") return "resend_network_error";
  if (result.reason === "http_error") return `resend_http_${result.status ?? 0}`;
  if (result.reason === "invalid_response") return "invalid_resend_response";
  return result.reason;
}

function defaultLogClient(): LogClient | null {
  if (!env("SUPABASE_SERVICE_ROLE_KEY") || !env("NEXT_PUBLIC_SUPABASE_URL")) return null;
  return createSupabaseAdminClient() as unknown as LogClient | null;
}

async function logDelivery(
  options: EmailOptions | undefined,
  entry: {
    category: EmailCategory;
    template: string;
    recipient: string;
    senderDomain: string;
    status: "sent" | "failed" | "suppressed";
    providerMessageId?: string | null;
    failureReason?: string | null;
  },
) {
  try {
    const client = options?.log === undefined ? defaultLogClient() : options.log;
    if (!client || typeof client.from !== "function") return;
    const { error } = await client.from("email_delivery_log").insert({
      category: entry.category,
      template: entry.template.slice(0, 80),
      recipient: entry.recipient.slice(0, 254),
      sender_domain: entry.senderDomain.slice(0, 253),
      status: entry.status,
      provider_message_id: entry.providerMessageId ?? null,
      failure_reason: entry.failureReason?.slice(0, 300) ?? null,
    });
    if (error) console.error("Could not write the email delivery log.");
  } catch {
    // Logging must never affect delivery.
  }
}

async function deliver(
  category: EmailCategory,
  sender: string,
  message: EmailMessage,
  headers: Record<string, string>,
  options?: EmailOptions,
): Promise<EmailSendResult> {
  const key = apiKey(category);
  const recipient = message.to.trim().toLowerCase();
  const senderDomain = emailAddressDomain(sender) ?? "unknown";
  if (!key) return { ok: false, reason: "not_configured" };

  const finish = async (result: EmailSendResult) => {
    await logDelivery(options, {
      category,
      template: message.template,
      recipient,
      senderDomain,
      status: result.ok ? "sent" : "failed",
      providerMessageId: result.ok ? result.id : null,
      failureReason: result.ok ? null : resendFailureCode(result),
    });
    return result;
  };

  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: sender,
        to: [message.to],
        ...(message.cc?.length ? { cc: message.cc } : {}),
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        subject: message.subject,
        ...(message.html ? { html: message.html } : {}),
        text: message.text,
        ...(message.tags?.length ? { tags: message.tags } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
      }),
      ...(message.timeoutMs ? { signal: AbortSignal.timeout(message.timeoutMs) } : {}),
    });
  } catch {
    return finish({ ok: false, reason: "network_error" });
  }
  if (!response.ok) return finish({ ok: false, reason: "http_error", status: response.status });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return finish({ ok: false, reason: "invalid_response" });
  }
  const id = typeof body === "object" && body !== null ? (body as { id?: unknown }).id : null;
  if (typeof id !== "string" || !id || id.length > 200) return finish({ ok: false, reason: "invalid_response" });
  return finish({ ok: true, id });
}

/** Essential service email from the transactional domain. Never checks marketing consent. */
export async function sendTransactionalEmail(message: EmailMessage, options?: EmailOptions): Promise<EmailSendResult> {
  const sender = transactionalSender();
  const problem = senderProblem("transactional", sender);
  if (problem) {
    if (problem !== "not_configured") console.error("The transactional email sender is not on an allowed domain.", { problem });
    return { ok: false, reason: problem };
  }
  if (!EMAIL_PATTERN.test(message.to.trim())) return { ok: false, reason: "invalid_recipient" };
  return deliver("transactional", sender as string, message, {}, options);
}

// ---------------------------------------------------------------------------
// Marketing
// ---------------------------------------------------------------------------

function unsubscribeSecret(): string | null {
  const secret = env("MARKETING_UNSUBSCRIBE_SECRET");
  return secret && Buffer.byteLength(secret) >= 32 ? secret : null;
}

function unsubscribeSignature(email: string, secret: string): string {
  return createHmac("sha256", secret).update(`marketing-unsubscribe:${email.trim().toLowerCase()}`).digest("base64url");
}

/** Signed unsubscribe links. The address is encoded, never stored in plain text in the URL. */
export function createUnsubscribeToken(email: string): { e: string; t: string } | null {
  const secret = unsubscribeSecret();
  if (!secret) return null;
  const normalised = email.trim().toLowerCase();
  return { e: Buffer.from(normalised).toString("base64url"), t: unsubscribeSignature(normalised, secret) };
}

export function verifyUnsubscribeToken(encodedEmail: string, token: string): string | null {
  const secret = unsubscribeSecret();
  if (!secret || encodedEmail.length > 400 || token.length > 100) return null;
  let email: string;
  try {
    email = Buffer.from(encodedEmail, "base64url").toString("utf8").trim().toLowerCase();
  } catch {
    return null;
  }
  if (!EMAIL_PATTERN.test(email) || email.length > 254) return null;
  const expected = Buffer.from(unsubscribeSignature(email, secret));
  const provided = Buffer.from(token);
  return expected.length === provided.length && timingSafeEqual(expected, provided) ? email : null;
}

export function unsubscribeUrls(email: string): { page: string; oneClick: string } | null {
  const token = createUnsubscribeToken(email);
  if (!token) return null;
  const query = new URLSearchParams(token).toString();
  return { page: `${SITE_URL}/unsubscribe?${query}`, oneClick: `${SITE_URL}/api/email/unsubscribe?${query}` };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

/**
 * Marketing email from the marketing domain. Consent, account status and the suppression list
 * are checked immediately before sending, and every message carries a working unsubscribe link.
 */
export async function sendMarketingEmail(
  message: EmailMessage,
  consentClient: RpcClient | null,
  options?: EmailOptions,
): Promise<EmailSendResult> {
  const sender = marketingSender();
  const problem = senderProblem("marketing", sender);
  if (problem) {
    if (problem !== "not_configured") console.error("The marketing email sender is not on the marketing domain.", { problem });
    return { ok: false, reason: problem };
  }
  const recipient = message.to.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(recipient)) return { ok: false, reason: "invalid_recipient" };
  const links = unsubscribeUrls(recipient);
  if (!links || !consentClient) return { ok: false, reason: "not_configured" };

  const { data, error } = await consentClient.rpc("marketing_email_recipient_status", { p_email: recipient });
  const status = typeof data === "object" && data !== null ? (data as { allowed?: unknown; reason?: unknown }) : null;
  if (error || status?.allowed !== true) {
    const reason: EmailFailure = error ? "not_configured" : status?.reason === "no_consent" || status?.reason === "no_account" ? "no_consent" : "suppressed";
    await logDelivery(options, {
      category: "marketing",
      template: message.template,
      recipient,
      senderDomain: emailAddressDomain(sender as string) ?? "unknown",
      status: "suppressed",
      failureReason: error ? "consent_check_failed" : String(status?.reason ?? "not_allowed"),
    });
    return { ok: false, reason };
  }

  const text = `${message.text}\n\n—\nYou're receiving this because you opted in to CloverLoop news.\nUnsubscribe: ${links.page}`;
  const html = message.html
    ? `${message.html}<p style="margin-top:32px;color:#6b746f;font-size:12px;line-height:1.5">You're receiving this because you opted in to CloverLoop news. <a href="${escapeHtml(links.page)}" style="color:#6b746f">Unsubscribe</a></p>`
    : undefined;
  return deliver(
    "marketing",
    sender as string,
    { ...message, to: recipient, text, html },
    { "List-Unsubscribe": `<${links.oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    options,
  );
}
