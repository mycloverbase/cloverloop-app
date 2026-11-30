import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { encryptGoogleToken, exchangeGoogleCode, getGoogleOAuthConfig, revokeGoogleToken } from "@/lib/google/calendar";
import { SITE_URL } from "@/lib/site";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const back = (status: string) => NextResponse.redirect(new URL(`/dashboard/events/calendar?google=${status}`, SITE_URL));

/** Google OAuth callback: single-use state bound to the signed-in creator; tokens stored encrypted. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return back("denied");
  const config = getGoogleOAuthConfig();
  const admin = createSupabaseAdminClient();
  const supabase = await createSupabaseServerClient();
  if (!config || !admin || !supabase) return back("not_configured");
  if (!code || !state || !/^[A-Za-z0-9_-]{43}$/.test(state)) return back("error");
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/login", SITE_URL));

  const { data: claimed } = await admin
    .from("google_oauth_states")
    .update({ used_at: new Date().toISOString() })
    .eq("state_hash", createHash("sha256").update(state).digest("hex"))
    .eq("creator_id", user.id)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("creator_id")
    .maybeSingle();
  if (!claimed) return back("expired");

  let tokens;
  try {
    tokens = await exchangeGoogleCode(config, code);
  } catch {
    return back("error");
  }
  if (!tokens.hasRequiredScopes) {
    await revokeGoogleToken(tokens.refreshToken);
    return back("scopes");
  }
  const { error } = await admin.from("creator_google_calendar_connections").upsert({
    creator_id: user.id,
    google_email: tokens.email,
    calendar_id: "primary",
    access_token_encrypted: encryptGoogleToken(tokens.accessToken, user.id, "access"),
    refresh_token_encrypted: encryptGoogleToken(tokens.refreshToken, user.id, "refresh"),
    token_expires_at: tokens.expiresAt,
    granted_scopes: tokens.scope.slice(0, 1000),
    status: "connected",
    last_error_code: null,
    connected_at: new Date().toISOString(),
  });
  if (error) {
    await revokeGoogleToken(tokens.refreshToken);
    return back("error");
  }
  return back("connected");
}
