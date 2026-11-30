import { NextResponse, type NextRequest } from "next/server";
import { verifyUnsubscribeToken } from "@/lib/email/send";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };

async function readParams(request: NextRequest): Promise<{ e: string; t: string; fromPage: boolean }> {
  let e = request.nextUrl.searchParams.get("e") ?? "";
  let t = request.nextUrl.searchParams.get("t") ?? "";
  let fromPage = false;
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    try {
      const form = await request.formData();
      // Mail clients send "List-Unsubscribe=One-Click"; our own page sends e, t and source.
      if (typeof form.get("e") === "string") e = String(form.get("e"));
      if (typeof form.get("t") === "string") t = String(form.get("t"));
      fromPage = form.get("source") === "page";
    } catch {
      // Fall back to the query string.
    }
  }
  return { e, t, fromPage };
}

/** One-click (RFC 8058) and confirmation-page unsubscribes. GET never changes anything. */
export async function POST(request: NextRequest) {
  const { e, t, fromPage } = await readParams(request);
  const email = verifyUnsubscribeToken(e, t);
  if (!email) {
    return fromPage
      ? NextResponse.redirect(new URL("/unsubscribe?status=invalid", request.url), { status: 303, headers })
      : NextResponse.json({ error: "Invalid unsubscribe link." }, { status: 400, headers });
  }
  const admin = createSupabaseAdminClient();
  if (!admin) {
    return fromPage
      ? NextResponse.redirect(new URL(`/unsubscribe?status=error&e=${encodeURIComponent(e)}&t=${encodeURIComponent(t)}`, request.url), { status: 303, headers })
      : NextResponse.json({ error: "Unsubscribe is unavailable. Please try again." }, { status: 503, headers });
  }
  const { error } = await admin.rpc("suppress_marketing_email", {
    p_email: email,
    p_reason: "unsubscribed",
    p_source: fromPage ? "unsubscribe_link" : "one_click",
  });
  if (error) {
    console.error("Could not record a marketing unsubscribe.", { code: error.code });
    return fromPage
      ? NextResponse.redirect(new URL(`/unsubscribe?status=error&e=${encodeURIComponent(e)}&t=${encodeURIComponent(t)}`, request.url), { status: 303, headers })
      : NextResponse.json({ error: "Unsubscribe could not be saved. Please try again." }, { status: 503, headers });
  }
  return fromPage
    ? NextResponse.redirect(new URL("/unsubscribe?status=done", request.url), { status: 303, headers })
    : NextResponse.json({ unsubscribed: true }, { headers });
}

export async function GET(request: NextRequest) {
  const target = new URL("/unsubscribe", request.url);
  for (const key of ["e", "t"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  return NextResponse.redirect(target, { status: 303, headers });
}
