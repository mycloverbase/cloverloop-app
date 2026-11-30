import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc }) }));

import { joinAutoDmWaitlistAction } from "@/app/dashboard/auto-dm/actions";
import { GET as instagramConnect } from "@/app/api/instagram/connect/route";
import { normaliseInstagramUsername, parseAutoDmWorkspace } from "@/lib/auto-dm";
import { describeAuthError, validateAuthFields } from "@/lib/auth-form-validation";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => rpc.mockResolvedValue({ data: {}, error: null }));
afterEach(() => vi.unstubAllEnvs());

describe("Auto DM", () => {
  it("normalises Instagram usernames", () => {
    expect(normaliseInstagramUsername(" @Priya.Draws ")).toBe("priya.draws");
    expect(normaliseInstagramUsername("bad name")).toBeNull();
    expect(normaliseInstagramUsername("a".repeat(31))).toBeNull();
  });

  it("joins the waitlist with the normalised handle", async () => {
    const result = await joinAutoDmWaitlistAction(form({ instagram_username: "@Priya.Draws", use_case: "  Send my guide  " }));
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("join_auto_dm_waitlist", { p_instagram_username: "priya.draws", p_use_case: "Send my guide" });
  });

  it("validates before calling the database and explains Pro and duplicate refusals", async () => {
    expect(await joinAutoDmWaitlistAction(form({ instagram_username: "no spaces" }))).toEqual(expect.objectContaining({ ok: false, field: "instagram_username" }));
    expect(await joinAutoDmWaitlistAction(form({ instagram_username: "ok", use_case: "x".repeat(1001) }))).toEqual(expect.objectContaining({ ok: false, field: "use_case" }));
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PRORQ" } });
    expect((await joinAutoDmWaitlistAction(form({ instagram_username: "ok" }))).message).toMatch(/Pro Creator/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "AWDUP" } });
    expect((await joinAutoDmWaitlistAction(form({ instagram_username: "ok" }))).message).toMatch(/already on the Auto DM waitlist/);
  });

  it("parses the workspace", () => {
    expect(parseAutoDmWorkspace({ is_pro: true, entry: { instagram_username: "p", status: "waiting", created_at: "2026-11-30T00:00:00Z" } }))
      .toEqual({ isPro: true, entry: { instagramUsername: "p", useCase: null, status: "waiting", createdAt: "2026-11-30T00:00:00Z" } });
    expect(parseAutoDmWorkspace(null)).toEqual({ isPro: false, entry: null });
  });

  it("doesn't start any Instagram connection while Auto DM isn't released", async () => {
    vi.stubEnv("AUTO_DM_LIVE", "");
    const response = await instagramConnect(new Request("https://cloverloop.test/api/instagram/connect"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://cloverloop.test/dashboard/auto-dm");
  });
});

describe("login and sign-up form validation", () => {
  it("shows field errors before calling Supabase", () => {
    expect(validateAuthFields("login", "", "")).toEqual({ email: "Enter your email address.", password: "Enter your password." });
    expect(validateAuthFields("signup", "someone@example", "short")).toEqual({ email: "Enter a valid email address.", password: "Use at least 8 characters." });
    expect(validateAuthFields("login", " someone@example.com ", "x")).toEqual({});
  });

  it("puts Supabase errors next to the right field", () => {
    expect(describeAuthError("login", new Error("Invalid login credentials"))).toEqual({ field: "password", message: "The email or password is incorrect." });
    expect(describeAuthError("login", new Error("Email not confirmed")).field).toBe("email");
    expect(describeAuthError("signup", new Error("User already registered")).field).toBe("email");
    expect(describeAuthError("signup", new Error("Email rate limit exceeded")).field).toBeUndefined();
    expect(describeAuthError("signup", "weird").message).toBe("Your account could not be created. Please try again.");
  });
});
