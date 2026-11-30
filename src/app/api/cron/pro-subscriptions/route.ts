import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getProBillingConfig, isProBillingEnabled } from "@/lib/billing/config";
import { syncProSubscription } from "@/lib/billing/razorpay-billing";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 120;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || !authorization?.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private" } });
}

/** Daily safety net: re-syncs subscriptions whose period ended or that haven't synced in 12 hours. */
export async function GET(request: Request) {
  if (!isAuthorized(request)) return json({ error: "Unauthorized." }, 401);
  if (!isProBillingEnabled()) return json({ skipped: true, reason: "Pro Creator billing is disabled." });
  const config = getProBillingConfig();
  const admin = createSupabaseAdminClient();
  if (!config || !admin) return json({ error: "Pro Creator billing is not configured." }, 503);

  const { data, error } = await admin.rpc("list_creator_subscriptions_to_sync", {
    p_environment: config.environment,
    p_limit: 100,
  });
  if (error) {
    console.error("Pro subscriptions to sync could not be listed.", { code: error.code });
    return json({ error: "Subscription sync is unavailable." }, 503);
  }
  const ids = (Array.isArray(data) ? data : [])
    .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>).provider_subscription_id : null))
    .filter((id): id is string => typeof id === "string");

  let synced = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      await syncProSubscription(admin, config, id);
      synced += 1;
    } catch {
      failed += 1;
    }
  }
  return json({ environment: config.environment, checked: ids.length, synced, failed });
}
