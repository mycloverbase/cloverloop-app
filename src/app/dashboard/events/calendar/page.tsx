import type { Metadata } from "next";
import { CalendarCheck2 } from "lucide-react";
import { GoogleCalendarDisconnect } from "@/components/events/google-calendar-disconnect";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import { ProLockedNotice } from "@/components/events/events-overview";
import { getGoogleOAuthConfig } from "@/lib/google/calendar";
import { loadEventsWorkspace } from "@/lib/events/load";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Calendar integration | CloverLoop creator dashboard", robots: { index: false, follow: false } };

const notices: Record<string, [string, "success" | "error" | "warning"]> = {
  connected: ["Google Calendar is connected.", "success"],
  denied: ["Google access wasn't granted. Nothing was connected.", "warning"],
  expired: ["That sign-in link expired. Please try again.", "warning"],
  scopes: ["Allow both calendar permissions so CloverLoop can check availability and add bookings.", "warning"],
  pro_required: ["Calendar integration is part of Pro Creator.", "warning"],
  not_configured: ["Google Calendar isn't configured on CloverLoop yet.", "warning"],
  error: ["Google Calendar couldn't be connected. Please try again.", "error"],
};

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const { google } = await searchParams;
  const { workspace, user } = await loadEventsWorkspace();
  const admin = createSupabaseAdminClient();
  const { data: connection } = admin
    ? await admin.from("creator_google_calendar_connections").select("google_email,status,connected_at,last_error_code").eq("creator_id", user.id).maybeSingle()
    : { data: null };
  const configured = Boolean(getGoogleOAuthConfig());
  const notice = google ? notices[google] : undefined;

  return (
    <>
      {!workspace.isPro ? <ProLockedNotice /> : null}
      {notice ? <p className={`dashboard-message dashboard-message-${notice[1]}`} role="status">{notice[0]}</p> : null}
      <section className="dashboard-card events-calendar" aria-labelledby="calendar-title">
        <span className="events-calendar-icon" aria-hidden="true"><CalendarCheck2 size={22} /></span>
        <div>
          <span className="dashboard-card-label">Google Calendar</span>
          <h2 id="calendar-title">
            {connection?.status === "connected" ? `Connected as ${connection.google_email ?? "your Google account"}` : connection?.status === "revoked" ? "Access was removed in Google" : "Not connected"}
          </h2>
          <ul className="events-calendar-points">
            <li>Times that are busy in your calendar are hidden from one-to-one booking pages.</li>
            <li>Each confirmed session is added to your calendar, with the customer invited.</li>
            <li>Online sessions get their own Google Meet link, shared only with you and the customer.</li>
            <li>CloverLoop only asks to see free/busy times and to manage the events it creates.</li>
          </ul>
          {connection?.status === "revoked" || connection?.status === "error" ? (
            <p className="events-form-note">Reconnect to keep availability and Meet links working. Until then, busy times from Google aren&apos;t checked{connection.status === "error" ? " and new bookings may wait for a calendar check" : ""}.</p>
          ) : null}
        </div>
        <div className="events-calendar-actions">
          {!configured ? (
            <p className="order-muted">Coming soon</p>
          ) : connection?.status === "connected" ? (
            <GoogleCalendarDisconnect />
          ) : workspace.isPro ? (
            <form action="/api/google/calendar/connect" method="get">
              <PendingNavigationSubmitButton
                className="button"
                pendingLabel={connection ? "Reconnecting Google Calendar..." : "Connecting Google Calendar..."}
              >
                {connection ? "Reconnect Google Calendar" : "Connect Google Calendar"}
              </PendingNavigationSubmitButton>
            </form>
          ) : null}
        </div>
      </section>
    </>
  );
}
