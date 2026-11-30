import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createUnsubscribeToken,
  emailAddressDomain,
  isMarketingEmailConfigured,
  isTransactionalEmailConfigured,
  resendFailureCode,
  sendMarketingEmail,
  sendTransactionalEmail,
  senderProblem,
  verifyUnsubscribeToken,
} from "@/lib/email/send";

const message = { to: "buyer@example.com", subject: "Your download", text: "Hello", html: "<p>Hello</p>", template: "purchase_delivery" };

function logClient() {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    client: { from: vi.fn(() => ({ insert: vi.fn(async (row: Record<string, unknown>) => { rows.push(row); return { error: null }; }) })) },
  };
}

function resendOk(id = "email_123") {
  return vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => Response.json({ id }));
}

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "CloverLoop <support@app.cloverloop.in>");
  vi.stubEnv("MARKETING_EMAIL_FROM", "CloverLoop <hello@mail.cloverloop.in>");
  vi.stubEnv("MARKETING_UNSUBSCRIBE_SECRET", "unsubscribe-secret-that-is-long-enough!!");
  vi.stubEnv("RESEND_FROM_EMAIL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sender domains", () => {
  it("reads the domain from a display-name sender", () => {
    expect(emailAddressDomain("CloverLoop <support@App.CloverLoop.in>")).toBe("app.cloverloop.in");
    expect(emailAddressDomain("hello@mail.cloverloop.in")).toBe("mail.cloverloop.in");
    expect(emailAddressDomain("not an email")).toBeNull();
  });

  it("keeps transactional mail off the marketing domain and marketing mail on it", () => {
    expect(senderProblem("transactional", "CloverLoop <support@app.cloverloop.in>")).toBeNull();
    expect(senderProblem("transactional", "CloverLoop <hello@mail.cloverloop.in>")).toBe("wrong_sender_domain");
    expect(senderProblem("marketing", "CloverLoop <hello@mail.cloverloop.in>")).toBeNull();
    expect(senderProblem("marketing", "CloverLoop <support@app.cloverloop.in>")).toBe("wrong_sender_domain");
    expect(senderProblem("marketing", null)).toBe("not_configured");
  });

  it("still accepts the older RESEND_FROM_EMAIL for transactional mail", () => {
    vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "");
    vi.stubEnv("RESEND_FROM_EMAIL", "CloverLoop <support@app.cloverloop.in>");
    expect(isTransactionalEmailConfigured()).toBe(true);
  });

  it("refuses to send transactional mail from the marketing domain", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "CloverLoop <hello@mail.cloverloop.in>");
    const fetchMock = resendOk();
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendTransactionalEmail(message, { log: null });
    expect(result).toEqual({ ok: false, reason: "wrong_sender_domain" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isTransactionalEmailConfigured()).toBe(false);
  });
});

describe("sendTransactionalEmail", () => {
  it("sends from the transactional domain without any consent check, and logs it", async () => {
    const fetchMock = resendOk("email_abc");
    vi.stubGlobal("fetch", fetchMock);
    const log = logClient();
    const result = await sendTransactionalEmail(
      { ...message, replyTo: "help@cloverloop.in", idempotencyKey: "purchase-1-0", tags: [{ name: "cloverloop_order_id", value: "1" }] },
      { log: log.client },
    );
    expect(result).toEqual({ ok: true, id: "email_abc" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("purchase-1-0");
    const body = JSON.parse(String(init?.body));
    expect(body.from).toBe("CloverLoop <support@app.cloverloop.in>");
    expect(body.to).toEqual(["buyer@example.com"]);
    expect(body.reply_to).toBe("help@cloverloop.in");
    expect(body.headers).toBeUndefined();
    expect(log.rows).toEqual([expect.objectContaining({
      category: "transactional",
      template: "purchase_delivery",
      recipient: "buyer@example.com",
      sender_domain: "app.cloverloop.in",
      status: "sent",
      provider_message_id: "email_abc",
    })]);
  });

  it("reports and logs provider failures with the codes delivery records already use", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    const log = logClient();
    const result = await sendTransactionalEmail(message, { log: log.client });
    expect(result).toEqual({ ok: false, reason: "http_error", status: 503 });
    if (!result.ok) expect(resendFailureCode(result)).toBe("resend_http_503");
    expect(log.rows[0]).toEqual(expect.objectContaining({ status: "failed", failure_reason: "resend_http_503" }));

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const network = await sendTransactionalEmail(message, { log: null });
    expect(network.ok === false && resendFailureCode(network)).toBe("resend_network_error");
  });

  it("never lets a broken delivery log affect sending", async () => {
    vi.stubGlobal("fetch", resendOk());
    const broken = { from: () => { throw new Error("log down"); } };
    await expect(sendTransactionalEmail(message, { log: broken as never })).resolves.toEqual({ ok: true, id: "email_123" });
  });
});

describe("sendMarketingEmail", () => {
  const consent = (data: unknown) => ({ rpc: vi.fn(async () => ({ data, error: null })) });

  it("only sends to recipients the database says have consented", async () => {
    const fetchMock = resendOk();
    vi.stubGlobal("fetch", fetchMock);
    const log = logClient();
    const noConsent = consent({ allowed: false, reason: "no_consent" });
    expect(await sendMarketingEmail({ ...message, template: "newsletter" }, noConsent, { log: log.client })).toEqual({ ok: false, reason: "no_consent" });
    expect(noConsent.rpc).toHaveBeenCalledWith("marketing_email_recipient_status", { p_email: "buyer@example.com" });
    const unsubscribed = consent({ allowed: false, reason: "unsubscribed" });
    expect(await sendMarketingEmail({ ...message, template: "newsletter" }, unsubscribed, { log: log.client })).toEqual({ ok: false, reason: "suppressed" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.rows.map((row) => row.status)).toEqual(["suppressed", "suppressed"]);
  });

  it("refuses to send when consent can't be checked", async () => {
    const fetchMock = resendOk();
    vi.stubGlobal("fetch", fetchMock);
    const failing = { rpc: vi.fn(async () => ({ data: null, error: { code: "XX000" } })) };
    expect((await sendMarketingEmail(message, failing, { log: null })).ok).toBe(false);
    expect(await sendMarketingEmail(message, null, { log: null })).toEqual({ ok: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends from the marketing domain with a working one-click unsubscribe", async () => {
    const fetchMock = resendOk("email_m1");
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendMarketingEmail({ ...message, template: "newsletter" }, consent({ allowed: true }), { log: null });
    expect(result).toEqual({ ok: true, id: "email_m1" });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.from).toBe("CloverLoop <hello@mail.cloverloop.in>");
    expect(body.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const oneClick = /<([^>]+)>/.exec(body.headers["List-Unsubscribe"])?.[1] ?? "";
    const link = new URL(oneClick);
    expect(link.pathname).toBe("/api/email/unsubscribe");
    expect(verifyUnsubscribeToken(link.searchParams.get("e") ?? "", link.searchParams.get("t") ?? "")).toBe("buyer@example.com");
    expect(body.text).toContain("/unsubscribe?");
    expect(body.html).toContain("Unsubscribe");
  });

  it("is not configured without a marketing sender or unsubscribe secret", () => {
    expect(isMarketingEmailConfigured()).toBe(true);
    vi.stubEnv("MARKETING_UNSUBSCRIBE_SECRET", "short");
    expect(isMarketingEmailConfigured()).toBe(false);
  });
});

describe("unsubscribe tokens", () => {
  it("round-trip and reject tampering", () => {
    const token = createUnsubscribeToken("Someone@Example.com");
    expect(token).not.toBeNull();
    expect(verifyUnsubscribeToken(token!.e, token!.t)).toBe("someone@example.com");
    const other = Buffer.from("victim@example.com").toString("base64url");
    expect(verifyUnsubscribeToken(other, token!.t)).toBeNull();
    expect(verifyUnsubscribeToken(token!.e, `${token!.t.slice(0, -1)}x`)).toBeNull();
  });
});
