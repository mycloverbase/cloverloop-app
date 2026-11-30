import type { Metadata } from "next";
import { AnalyticsCards } from "@/components/events/events-overview";
import { money } from "@/lib/events/dashboard";
import { loadEventsWorkspace } from "@/lib/events/load";
import { formatInZone } from "@/lib/events/time";

export const metadata: Metadata = { title: "Event analytics | CloverLoop creator dashboard", robots: { index: false, follow: false } };

export default async function EventAnalyticsPage() {
  const { workspace } = await loadEventsWorkspace();
  const { analytics } = workspace;
  return (
    <>
      <AnalyticsCards analytics={analytics} />
      <section className="dashboard-card events-money" aria-labelledby="events-money-title">
        <h2 id="events-money-title">Revenue</h2>
        <dl className="order-totals">
          <div><dt>Gross ticket and session revenue</dt><dd>{money(analytics.grossRevenuePaise)}</dd></div>
          <div><dt>Refunds due (to issue in Razorpay)</dt><dd>{money(analytics.refundsDuePaise)}</dd></div>
          <div><dt>Refunded</dt><dd>−{money(analytics.refundedPaise)}</dd></div>
          <div><dt>CloverLoop platform fee</dt><dd>{money(analytics.commissionPaise)}</dd></div>
          <div className="is-total"><dt>Net after refunds and fees</dt><dd>{money(analytics.grossRevenuePaise - analytics.refundedPaise - analytics.commissionPaise)}</dd></div>
        </dl>
        <p className="order-muted">Product sales are on the Orders page and gifts on the Gifts page; they&apos;re not counted here.</p>
      </section>
      <section className="dashboard-card order-list-card" aria-labelledby="events-by-event-title">
        <div className="order-list-heading"><h2 id="events-by-event-title">By event</h2></div>
        {workspace.events.length ? (
          <table className="order-table">
            <thead><tr><th scope="col">Event</th><th scope="col">Date</th><th scope="col" className="is-numeric">Sold</th><th scope="col" className="is-numeric">Revenue</th></tr></thead>
            <tbody>
              {workspace.events.map((event) => (
                <tr key={event.id}>
                  <td data-label="Event"><strong>{event.title}</strong><span className="order-muted">{event.status}</span></td>
                  <td data-label="Date">{formatInZone(event.startsAt, event.timezone)}</td>
                  <td data-label="Sold" className="is-numeric">{event.confirmedCount} / {event.capacity}</td>
                  <td data-label="Revenue" className="is-numeric">{money(event.revenuePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="events-empty-row">No events yet.</p>}
      </section>
      <section className="dashboard-card order-list-card" aria-labelledby="events-by-service-title">
        <div className="order-list-heading"><h2 id="events-by-service-title">One-to-one sessions</h2></div>
        {workspace.services.length ? (
          <table className="order-table">
            <thead><tr><th scope="col">Service</th><th scope="col">Status</th><th scope="col" className="is-numeric">Sessions booked</th></tr></thead>
            <tbody>
              {workspace.services.map((service) => (
                <tr key={service.id}>
                  <td data-label="Service"><strong>{service.name}</strong></td>
                  <td data-label="Status">{service.status}</td>
                  <td data-label="Sessions booked" className="is-numeric">{service.confirmedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="events-empty-row">No services yet.</p>}
      </section>
    </>
  );
}
