import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { verifyUnsubscribeToken } from "@/lib/email/send";
import "./unsubscribe.css";

export const metadata: Metadata = {
  title: "Email preferences | CloverLoop",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  if (!name || !domain) return email;
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, name.length - 2)))}@${domain}`;
}

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = first(params.status);
  const e = first(params.e);
  const t = first(params.t);
  const email = e && t ? verifyUnsubscribeToken(e, t) : null;

  return (
    <main className="unsubscribe-page">
      <Link className="unsubscribe-brand" href="/" aria-label="CloverLoop home">
        <Image src="/images/brand/logo.png" alt="CloverLoop" width={143} height={54} priority />
      </Link>
      <section className="unsubscribe-card" aria-live="polite">
        {status === "done" ? (
          <>
            <h1>You&apos;re unsubscribed</h1>
            <p>You won&apos;t receive CloverLoop news, updates or promotions any more.</p>
            <p className="unsubscribe-note">
              We&apos;ll still send essential emails about your account, payments, orders and bookings.
              You can opt in again any time from Account settings.
            </p>
          </>
        ) : email ? (
          <>
            <h1>Unsubscribe from CloverLoop news?</h1>
            <p>Stop newsletters, product announcements and promotions to <strong>{maskEmail(email)}</strong>.</p>
            {status === "error" ? (
              <p className="unsubscribe-error" role="alert">That didn&apos;t work. Please try again.</p>
            ) : null}
            <form method="post" action="/api/email/unsubscribe">
              <input type="hidden" name="e" value={e} />
              <input type="hidden" name="t" value={t} />
              <input type="hidden" name="source" value="page" />
              <button type="submit" className="button">Unsubscribe</button>
            </form>
            <p className="unsubscribe-note">Essential emails about your account, payments, orders and bookings aren&apos;t affected.</p>
          </>
        ) : (
          <>
            <h1>This link doesn&apos;t work</h1>
            <p>The unsubscribe link is incomplete or has been changed. Use the link in the latest email, or turn off marketing emails in your Account settings.</p>
            <Link className="button button-secondary" href="/dashboard/settings">Account settings</Link>
          </>
        )}
      </section>
    </main>
  );
}
