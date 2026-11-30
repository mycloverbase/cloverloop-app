import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { buildGoogleAuthorizationUrl, getGoogleOAuthConfig } from "@/lib/google/calendar";
import { SITE_URL } from "@/lib/site";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const back = (status: string) => NextResponse.redirect(new URL(`/dashboard/events/calendar?google=${status}`, SITE_URL));

/** Starts Google OAuth for a signed-in Pro Creator. */
export async function GET() {
  const config = getGoogleOAuthConfig();
  const admin = createSupabaseAdminClient();
  const supabase = await createSupabaseServerClient();
  if (!config || !admin || !supabase) return back("not_configured");
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/login", SITE_URL));
  const { data: isPro } = await admin.rpc("creator_is_pro", { p_creator_id: user.id });
  if (isPro !== true) return back("pro_required");

  const state = randomBytes(32).toString("base64url");
  const { error } = await admin.from("google_oauth_states").insert({
    state_hash: createHash("sha256").update(state).digest("hex"),
    creator_id: user.id,
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (error) return back("error");
  return NextResponse.redirect(buildGoogleAuthorizationUrl(config, state));
}
