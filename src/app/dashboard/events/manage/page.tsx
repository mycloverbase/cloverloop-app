import type { Metadata } from "next";
import Link from "next/link";
import { ProLockedNotice } from "@/components/events/events-overview";
import { money, WEEKDAYS } from "@/lib/events/dashboard";
import { loadEventsWorkspace } from "@/lib/events/load";
import { formatInZone } from "@/lib/events/time";

export const metadata: Metadata = { title: "Manage events | CloverLoop creator dashboard", robots: { index: false, follow: false } };

const statusClass: Record<string, string> = { published: "is-paid", draft: "is-pending", cancelled: "is-failed", archived: "is-pending" };

export default async function ManageEventsPage() {
  const { workspace, storefront } = await loadEventsWorkspace();
  const publicBase = storefront?.status === "published" ? `/${encodeURIComponent(storefront.username)}` : null;
  return (
    <>
      {!workspace.isPro ? <ProLockedNotice /> : null}
      <section className="dashboard-card order-list-card" aria-labelledby="manage-events-title">
        <div className="order-list-heading">
          <h2 id="manage-events-title">Workshops and live shows</h2>
          {workspace.isPro ? <Link className="dashboard-text-link" href="/dashboard/events/new?type=workshop">New event</Link> : null}
        </div>
        {workspace.events.length ? (
          <table className="order-table">
            <thead><tr><th scope="col">Event</th><th scope="col">When</th><th scope="col" className="is-numeric">Tickets</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {workspace.events.map((event) => (
                <tr key={event.id}>
                  <td data-label="Event">
                    <strong>{event.title}</strong>
                    <span className="order-muted">{event.eventType === "workshop" ? "Online workshop" : `Live show · ${event.format === "online" ? "online" : "in person"}`} · {money(event.ticketPricePaise)}</span>
                  </td>
                  <td data-label="When">{formatInZone(event.startsAt, event.timezone)}</td>
                  <td data-label="Tickets" className="is-numeric">{event.confirmedCount} / {event.capacity}</td>
                  <td data-label="Status"><span className={`order-status-badge ${statusClass[event.status]}`}>{event.status}</span></td>
                  <td data-label="Actions" className="events-row-actions">
                    {event.status !== "cancelled" ? <Link href={`/dashboard/events/manage/event/${event.id}`}>Edit</Link> : null}
                    {publicBase && event.status === "published" ? <Link href={`${publicBase}/events/${event.id}`} target="_blank">View</Link> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="events-empty-row">No workshops or live shows yet.</p>}
      </section>

      <section className="dashboard-card order-list-card" aria-labelledby="manage-services-title">
        <div className="order-list-heading">
          <h2 id="manage-services-title">One-to-one services</h2>
          {workspace.isPro ? <Link className="dashboard-text-link" href="/dashboard/events/new?type=service">New service</Link> : null}
        </div>
        {workspace.services.length ? (
          <table className="order-table">
            <thead><tr><th scope="col">Service</th><th scope="col">Availability</th><th scope="col" className="is-numeric">Booked</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {workspace.services.map((service) => (
                <tr key={service.id}>
                  <td data-label="Service">
                    <strong>{service.name}</strong>
                    <span className="order-muted">{service.durationMinutes} min · {money(service.pricePaise)} · {service.format === "online" ? "online" : "in person"}</span>
                  </td>
                  <td data-label="Availability">
                    <span className="order-muted">
                      {service.availability.length
                        ? [...new Set(service.availability.map((rule) => WEEKDAYS[rule.weekday].slice(0, 3)))].join(", ")
                        : "No times set"}
                    </span>
                  </td>
                  <td data-label="Booked" className="is-numeric">{service.confirmedCount}</td>
                  <td data-label="Status"><span className={`order-status-badge ${statusClass[service.status]}`}>{service.status}</span></td>
                  <td data-label="Actions" className="events-row-actions">
                    <Link href={`/dashboard/events/manage/service/${service.id}`}>Edit</Link>
                    {publicBase && service.status === "published" ? <Link href={`${publicBase}/sessions/${service.id}`} target="_blank">View</Link> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="events-empty-row">No one-to-one services yet.</p>}
      </section>
    </>
  );
}
