import type { Metadata } from "next";
import Link from "next/link";
import { AnalyticsCards, CreateChoices, ProLockedNotice, UpcomingBookings } from "@/components/events/events-overview";
import { parseBookingList } from "@/lib/events/dashboard";
import { loadEventsWorkspace } from "@/lib/events/load";

export const metadata: Metadata = { title: "Events | CloverLoop creator dashboard", robots: { index: false, follow: false } };

export default async function EventsOverviewPage() {
  const { supabase, environment, workspace } = await loadEventsWorkspace();
  const { data } = await supabase.rpc("get_my_event_bookings", {
    p_environment: environment,
    p_status: "confirmed",
    p_event_id: null,
    p_service_id: null,
    p_upcoming: true,
    p_limit: 5,
    p_offset: 0,
  });
  const upcoming = parseBookingList(data).bookings.reverse();

  return (
    <>
      {!workspace.isPro ? <ProLockedNotice /> : null}
      <AnalyticsCards analytics={workspace.analytics} />
      <div className="events-overview-grid">
        <section aria-labelledby="events-upcoming-title">
          <div className="events-section-heading">
            <h2 id="events-upcoming-title">Next up</h2>
            <Link className="dashboard-text-link" href="/dashboard/events/bookings">All bookings</Link>
          </div>
          <UpcomingBookings bookings={upcoming} />
        </section>
        <section aria-labelledby="events-create-title">
          <div className="events-section-heading">
            <h2 id="events-create-title">Create</h2>
          </div>
          <CreateChoices disabled={!workspace.isPro} />
        </section>
      </div>
    </>
  );
}
