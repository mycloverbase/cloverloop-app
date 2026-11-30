import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import { GET, POST } from "@/app/api/email/unsubscribe/route";
import { createUnsubscribeToken } from "@/lib/email/send";

beforeEach(() => {
  vi.stubEnv("MARKETING_UNSUBSCRIBE_SECRET", "unsubscribe-secret-that-is-long-enough!!");
  rpc.mockResolvedValue({ data: true, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("marketing unsubscribe", () => {
  it("handles a one-click unsubscribe from a mail client", async () => {
    const token = createUnsubscribeToken("reader@example.com")!;
    const response = await POST(new NextRequest(`https://cloverloop.test/api/email/unsubscribe?e=${token.e}&t=${token.t}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("suppress_marketing_email", { p_email: "reader@example.com", p_reason: "unsubscribed", p_source: "one_click" });
  });

  it("confirms from the unsubscribe page and redirects back", async () => {
    const token = createUnsubscribeToken("reader@example.com")!;
    const body = new URLSearchParams({ e: token.e, t: token.t, source: "page" });
    const response = await POST(new NextRequest("https://cloverloop.test/api/email/unsubscribe", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/unsubscribe?status=done");
    expect(rpc).toHaveBeenCalledWith("suppress_marketing_email", expect.objectContaining({ p_source: "unsubscribe_link" }));
  });

  it("rejects forged links without touching anyone's preferences", async () => {
    const forged = Buffer.from("victim@example.com").toString("base64url");
    const response = await POST(new NextRequest(`https://cloverloop.test/api/email/unsubscribe?e=${forged}&t=abc`, { method: "POST" }));
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("never unsubscribes on GET (link scanners), it only shows the confirmation page", async () => {
    const token = createUnsubscribeToken("reader@example.com")!;
    const response = await GET(new NextRequest(`https://cloverloop.test/api/email/unsubscribe?e=${token.e}&t=${token.t}`));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/unsubscribe?e=");
    expect(rpc).not.toHaveBeenCalled();
  });
});
