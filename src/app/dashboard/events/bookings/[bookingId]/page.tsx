import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Mail } from "lucide-react";
import { BookingActions } from "@/components/events/booking-actions";
import { BOOKING_STATUS_LABELS, money } from "@/lib/events/dashboard";
import { loadEventsWorkspace } from "@/lib/events/load";
import { formatInZone, timezoneLabel } from "@/lib/events/time";

export const metadata: Metadata = { title: "Booking | CloverLoop creator dashboard", robots: { index: false, follow: false } };

const meetingLabels: Record<string, string> = {
  not_required: "Not needed",
  pending: "Being created",
  ready: "Ready",
  failed: "Couldn't be created",
};

const activityLabels: Record<string, string> = {
  held: "Reserved during checkout",
  confirmed: "Payment verified, booking confirmed",
  payment_after_hold_refund_required: "Paid after the place was taken: refund due",
  cancelled: "Cancelled",
  rescheduled: "Rescheduled",
  refunded: "Marked refunded",
  completed: "Completed",
  meeting_ready: "Meeting link ready",
  meeting_failed: "Meeting link failed",
  expired: "Reservation expired",
};

export default async function BookingDetailPage({ params }: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) notFound();
  const { supabase } = await loadEventsWorkspace();
  const { data } = await supabase.rpc("get_my_event_booking", { p_booking_id: bookingId });
  if (!data || typeof data !== "object") notFound();
  const booking = data as Record<string, unknown>;
  const timezone = String(booking.timezone || "Asia/Kolkata");
  const status = String(booking.booking_status);
  const activity = Array.isArray(booking.activity) ? booking.activity as Record<string, unknown>[] : [];

  return (
    <>
      <Link className="order-back-link" href="/dashboard/events/bookings"><ArrowLeft size={16} aria-hidden="true" /> All bookings</Link>
      <div className="order-detail-grid">
        <section className="dashboard-card" aria-labelledby="booking-title">
          <span className="dashboard-card-label">{String(booking.booking_reference)} · {booking.booking_type === "service" ? "One-to-one" : "Ticket"}</span>
          <h2 id="booking-title">{String(booking.title)}</h2>
          <dl className="order-references events-detail-list">
            <div><dt>Status</dt><dd>{BOOKING_STATUS_LABELS[status] ?? status}{booking.refund_status === "required" ? " · refund due" : booking.refund_status === "refunded" ? " · refunded" : ""}</dd></div>
            <div><dt>When</dt><dd>{formatInZone(String(booking.starts_at), timezone, { dateStyle: "full", timeStyle: "short" })}</dd></div>
            <div><dt>Time zone</dt><dd>{timezoneLabel(timezone, new Date(String(booking.starts_at)))}</dd></div>
            <div><dt>Format</dt><dd>{booking.format === "in_person" ? `In person${booking.venue ? ` · ${String(booking.venue)}` : ""}` : "Online"}</dd></div>
            {booking.format === "online" ? <div><dt>Meeting link</dt><dd>{booking.meeting_url ? <a href={String(booking.meeting_url)} target="_blank" rel="noopener noreferrer">{String(booking.meeting_url)}</a> : meetingLabels[String(booking.meeting_setup_status)] ?? "—"}</dd></div> : null}
            {booking.cancellation_reason ? <div><dt>Cancellation</dt><dd>{String(booking.cancellation_reason)}</dd></div> : null}
            {Number(booking.reschedule_count) > 0 ? <div><dt>Rescheduled</dt><dd>{String(booking.reschedule_count)}×</dd></div> : null}
          </dl>
          <BookingActions
            bookingId={bookingId}
            status={status}
            refundStatus={String(booking.refund_status)}
            meetingStatus={String(booking.meeting_setup_status)}
            serviceId={typeof booking.service_id === "string" ? booking.service_id : null}
            timezone={timezone}
          />
          {booking.refund_status === "required" ? (
            <p className="events-form-note">Refunds are issued from your Razorpay dashboard (Transactions → Payments → {String(booking.razorpay_payment_id ?? "this payment")} → Refund). Then mark it refunded here so your reports stay accurate.</p>
          ) : null}
        </section>
        <div className="order-detail-side">
          <section className="dashboard-card" aria-labelledby="booking-customer-title">
            <span className="dashboard-card-label">Customer</span>
            <h2 id="booking-customer-title">{String(booking.customer_name)}</h2>
            <a className="order-buyer-email" href={`mailto:${String(booking.customer_email)}`}><Mail size={15} aria-hidden="true" /> {String(booking.customer_email)}</a>
          </section>
          <section className="dashboard-card" aria-labelledby="booking-payment-title">
            <span className="dashboard-card-label">Payment</span>
            <h2 id="booking-payment-title">{money(Number(booking.amount_paise))}</h2>
            <dl className="order-references">
              {booking.razorpay_payment_id ? <div><dt>Payment ID</dt><dd>{String(booking.razorpay_payment_id)}</dd></div> : null}
              <div><dt>CloverLoop fee</dt><dd>{money(Number(booking.platform_commission_amount_paise))}</dd></div>
            </dl>
          </section>
          {activity.length ? (
            <section className="dashboard-card" aria-labelledby="booking-activity-title">
              <span className="dashboard-card-label">Activity</span>
              <h2 id="booking-activity-title">History</h2>
              <ol className="order-activity">
                {activity.map((entry, index) => (
                  <li key={index}>
                    <span>{activityLabels[String(entry.type)] ?? String(entry.type)}{entry.actor && entry.actor !== "system" ? ` (${String(entry.actor)})` : ""}</span>
                    <time dateTime={String(entry.created_at)}>{formatInZone(String(entry.created_at), timezone)}</time>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
