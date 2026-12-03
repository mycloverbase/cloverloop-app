import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Ticket } from "lucide-react";
import { BOOKING_STATUS_LABELS, money, parseBookingList } from "@/lib/events/dashboard";
import { loadEventsWorkspace } from "@/lib/events/load";
import { formatInZone } from "@/lib/events/time";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";

export const metadata: Metadata = { title: "Bookings | CloverLoop creator dashboard", robots: { index: false, follow: false } };

const PAGE = 20;
const statuses = ["confirmed", "completed", "cancelled", "refunded", "refund_due"] as const;

export default async function BookingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const query = await searchParams;
  const status = statuses.includes(query.status as (typeof statuses)[number]) ? query.status! : null;
  const when = query.when === "past" ? "past" : query.when === "all" ? "all" : "upcoming";
  const page = Math.max(1, Math.min(Number(query.page) || 1, 1000));
  const { supabase, environment } = await loadEventsWorkspace();
  const { data, error } = await supabase.rpc("get_my_event_bookings", {
    p_environment: environment,
    p_status: status,
    p_event_id: null,
    p_service_id: null,
    p_upcoming: when === "all" ? null : when === "upcoming",
    p_limit: PAGE,
    p_offset: (page - 1) * PAGE,
  });
  if (error) throw new Error("Your bookings could not be loaded. Please try again.");
  const { total, bookings } = parseBookingList(data);
  const list = when === "upcoming" ? [...bookings].reverse() : bookings;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const link = (overrides: Record<string, string | number | null>) => {
    const params = new URLSearchParams();
    const merged = { status, when, page, ...overrides };
    if (merged.status) params.set("status", String(merged.status));
    if (merged.when !== "upcoming") params.set("when", String(merged.when));
    if (Number(merged.page) > 1) params.set("page", String(merged.page));
    const value = params.toString();
    return `/dashboard/events/bookings${value ? `?${value}` : ""}`;
  };

  return (
    <>
      <form className="dashboard-card order-filters events-booking-filters" method="get" aria-label="Filter bookings">
        <label>
          <span>When</span>
          <select name="when" defaultValue={when}>
            <option value="upcoming">Upcoming</option>
            <option value="past">Past</option>
            <option value="all">All</option>
          </select>
        </label>
        <label>
          <span>Status</span>
          <select name="status" defaultValue={status ?? ""}>
            <option value="">Any status</option>
            <option value="confirmed">Confirmed</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="refund_due">Refund due</option>
            <option value="refunded">Refunded</option>
          </select>
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
        </div>
      </form>
      {list.length ? (
        <section className="dashboard-card order-list-card" aria-labelledby="bookings-title">
          <div className="order-list-heading">
            <h2 id="bookings-title">Bookings</h2>
            <span>{total.toLocaleString("en-IN")} total</span>
          </div>
          <table className="order-table">
            <thead><tr><th scope="col">When</th><th scope="col">Booking</th><th scope="col">Customer</th><th scope="col" className="is-numeric">Paid</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {list.map((booking) => (
                <tr key={booking.id}>
                  <td data-label="When"><time dateTime={booking.startsAt}>{formatInZone(booking.startsAt, booking.timezone)}</time></td>
                  <td data-label="Booking">
                    <Link className="order-number-link" href={`/dashboard/events/bookings/${booking.id}`}>{booking.title}</Link>
                    <span className="order-muted">{booking.reference} · {booking.bookingType === "service" ? "one-to-one" : "ticket"}</span>
                  </td>
                  <td data-label="Customer"><strong>{booking.customerName}</strong><span className="order-muted">{booking.customerEmail}</span></td>
                  <td data-label="Paid" className="is-numeric"><strong>{money(booking.amountPaise)}</strong></td>
                  <td data-label="Status">
                    <span className={`order-status-badge ${booking.status === "confirmed" || booking.status === "completed" ? "is-paid" : booking.status === "refunded" ? "is-refunded" : "is-failed"}`}>
                      {BOOKING_STATUS_LABELS[booking.status] ?? booking.status}
                    </span>
                    {booking.refundStatus === "required" ? <span className="order-muted is-warning">Refund due</span> : null}
                    {booking.meetingStatus === "failed" && booking.status === "confirmed" ? <span className="order-muted is-warning">Meeting link needed</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 ? (
            <nav className="order-pagination" aria-label="Booking pages">
              {page > 1 ? <Link className="button button-secondary" href={link({ page: page - 1 })}><ChevronLeft size={16} aria-hidden="true" /> Previous</Link> : <span />}
              <span>Page {page} of {pages}</span>
              {page < pages ? <Link className="button button-secondary" href={link({ page: page + 1 })}>Next <ChevronRight size={16} aria-hidden="true" /></Link> : <span />}
            </nav>
          ) : null}
        </section>
      ) : (
        <div className="dashboard-card order-empty">
          <span aria-hidden="true"><Ticket size={22} /></span>
          <div><strong>No bookings here yet</strong><p>Confirmed bookings appear once payment is verified.</p></div>
        </div>
      )}
    </>
  );
}
