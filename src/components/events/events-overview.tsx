import Link from "next/link";
import { CalendarDays, Lock, Mic2, MonitorPlay, UserRound } from "lucide-react";
import { BOOKING_STATUS_LABELS, money, type EventAnalytics, type BookingListItem } from "@/lib/events/dashboard";
import { formatInZone } from "@/lib/events/time";

export function ProLockedNotice() {
  return (
    <section className="dashboard-card events-locked" aria-labelledby="events-locked-title">
      <span aria-hidden="true"><Lock size={18} /></span>
      <div>
        <h2 id="events-locked-title">Events are part of Pro Creator</h2>
        <p>Upgrade to publish workshops, live shows and one-to-one sessions. Anything you&apos;ve already sold stays here.</p>
      </div>
      <Link className="button" href="/dashboard/billing">Upgrade to Pro</Link>
    </section>
  );
}

export function AnalyticsCards({ analytics }: { analytics: EventAnalytics }) {
  const cards: [string, string, string?][] = [
    ["Total bookings", analytics.totalBookings.toLocaleString("en-IN"), "Paid bookings"],
    ["Successful bookings", analytics.successfulBookings.toLocaleString("en-IN"), `${analytics.upcomingBookings} upcoming`],
    ["Upcoming events", analytics.upcomingEvents.toLocaleString("en-IN"), "Published, not yet started"],
    ["Gross ticket revenue", money(analytics.grossRevenuePaise), "Before refunds"],
    ["Completed", analytics.completedBookings.toLocaleString("en-IN")],
    ["Cancelled", analytics.cancelledBookings.toLocaleString("en-IN"), analytics.refundsDuePaise ? `${money(analytics.refundsDuePaise)} refunds due` : undefined],
  ];
  return (
    <section className="events-metrics" aria-label="Event analytics">
      {cards.map(([label, value, hint]) => (
        <article className="dashboard-card" key={label}>
          <span className="dashboard-card-label">{label}</span>
          <strong>{value}</strong>
          {hint ? <small>{hint}</small> : null}
        </article>
      ))}
    </section>
  );
}

export function UpcomingBookings({ bookings }: { bookings: BookingListItem[] }) {
  if (!bookings.length) {
    return (
      <div className="dashboard-card order-empty">
        <span aria-hidden="true"><CalendarDays size={22} /></span>
        <div>
          <strong>No upcoming bookings</strong>
          <p>Bookings appear here once a payment is confirmed.</p>
        </div>
      </div>
    );
  }
  return (
    <ul className="dashboard-card events-upcoming">
      {bookings.map((booking) => (
        <li key={booking.id}>
          <time dateTime={booking.startsAt}>{formatInZone(booking.startsAt, booking.timezone)}</time>
          <div>
            <Link href={`/dashboard/events/bookings/${booking.id}`}>{booking.title}</Link>
            <span className="order-muted">{booking.customerName} · {booking.reference}</span>
          </div>
          <span className={`order-status-badge ${booking.status === "confirmed" ? "is-paid" : "is-pending"}`}>{BOOKING_STATUS_LABELS[booking.status] ?? booking.status}</span>
        </li>
      ))}
    </ul>
  );
}

export function CreateChoices({ disabled }: { disabled: boolean }) {
  const choices = [
    { type: "workshop", icon: MonitorPlay, title: "Online workshop", text: "A scheduled online class with limited seats and a private meeting link." },
    { type: "live_show", icon: Mic2, title: "Live show", text: "An online or in-person performance with tickets and a set capacity." },
    { type: "service", icon: UserRound, title: "One-to-one session", text: "Lessons, mentoring or consultations booked into your available times." },
  ];
  return (
    <div className="events-choices">
      {choices.map(({ type, icon: Icon, title, text }) => (
        disabled ? (
          <div key={type} className="dashboard-card events-choice is-disabled" aria-disabled="true">
            <Icon size={22} aria-hidden="true" />
            <strong>{title}</strong>
            <p>{text}</p>
          </div>
        ) : (
          <Link key={type} href={`/dashboard/events/new?type=${type}`} className="dashboard-card events-choice">
            <Icon size={22} aria-hidden="true" />
            <strong>{title}</strong>
            <p>{text}</p>
          </Link>
        )
      ))}
    </div>
  );
}
