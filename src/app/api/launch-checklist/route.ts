import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { isTransactionalEmailConfigured, sendTransactionalEmail } from "@/lib/email/send";
import { getLaunchChecklistEmailHtml, launchChecklistEmailText } from "@/lib/launch-checklist-email";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const checklistPdfFilename = "cloverloop-link-in-bio-launch-checklist.pdf";

export async function POST(request: Request) {
  let body: { email?: unknown; marketingConsent?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Please submit a valid email address." }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const marketingConsent = body.marketingConsent === true;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  if (!isTransactionalEmailConfigured()) {
    return NextResponse.json(
      { error: "Checklist email delivery is not configured yet. Please try again later." },
      { status: 503 },
    );
  }

  let checklistPdf: Buffer;
  try {
    checklistPdf = await readFile(join(process.cwd(), "public", "downloads", checklistPdfFilename));
  } catch (error) {
    console.error("Could not load the launch checklist PDF for email delivery.", error);
    return NextResponse.json(
      { error: "The checklist email is temporarily unavailable. Please try again later." },
      { status: 500 },
    );
  }

  // The checklist was requested, so it is a transactional email; marketing consent is separate.
  const requestId = request.headers.get("Idempotency-Key");
  const sent = await sendTransactionalEmail({
    to: email,
    replyTo: "info@cloverloop.in",
    subject: "Your link-in-bio store launch checklist",
    html: getLaunchChecklistEmailHtml(),
    text: launchChecklistEmailText,
    template: "launch_checklist",
    ...(requestId ? { idempotencyKey: requestId.slice(0, 200) } : {}),
    attachments: [{ filename: checklistPdfFilename, content: checklistPdf.toString("base64") }],
  });
  if (!sent.ok) {
    return NextResponse.json(
      {
        error: sent.reason === "network_error"
          ? "We couldn't reach the email provider. Please try again."
          : "The email provider couldn't deliver the checklist. Please try again later.",
      },
      { status: 502 },
    );
  }

  let marketingConsentSaved = !marketingConsent;
  if (marketingConsent) {
    const supabase = createSupabaseAdminClient();
    if (supabase) {
      try {
        // Explicit opt-in only (the box is unticked by default); records the time and source.
        const { error } = await supabase.rpc("record_email_subscription", {
          p_email: email,
          p_source: "launch_checklist",
        });
        if (error) {
          console.error("Could not save launch checklist marketing consent.", error.message);
        } else {
          marketingConsentSaved = true;
        }
      } catch (error) {
        console.error(
          "Could not save launch checklist marketing consent.",
          error instanceof Error ? error.message : "Unknown Supabase error.",
        );
      }
    } else {
      console.error("Could not save launch checklist marketing consent: Supabase admin client is not configured.");
    }
  }

  return NextResponse.json({ ok: true, marketingConsentSaved });
}
