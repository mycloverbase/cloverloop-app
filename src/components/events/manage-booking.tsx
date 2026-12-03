"use client";

import { CalendarDays, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { SlotPicker } from "@/components/events/slot-picker";
import { AsyncActionButton } from "@/components/pending-action-button";
import { formatInZone, timezoneLabel } from "@/lib/events/time";
import "./events-public.css";

type Booking = {
  booking_reference: string;
  booking_type: "event" | "service";
  booking_status: string;
  refund_status: string;
  customer_name: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  amount_paise: number;
  title: string;
  format: "online" | "in_person";
  venue: string | null;
  meeting_url: string | null;
  meeting_setup_status: string;
  cancellation_policy: string;
  cancellation_cutoff_hours: number;
  service_id: string | null;
  storefront_name: string;
  storefront_username: string;
};

const statusText: Record<string, string> = {
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  completed: "Completed",
  refunded: "Cancelled and refunded",
  pending_payment: "Waiting for payment",
  expired: "Not completed",
};

function readLink(): { ref: string; token: string } | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const ref = params.get("ref") ?? "";
  const token = params.get("token") ?? "";
  return /^BK-[A-F0-9]{8}$/i.test(ref) && /^[A-Za-z0-9_-]{43}$/.test(token) ? { ref, token } : null;
}

/** Customer self-service from the private link in their booking email. */
export function ManageBooking() {
  const [link, setLink] = useState<{ ref: string; token: string } | null | undefined>(undefined);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"none" | "cancel" | "reschedule">("none");
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");

  async function call(action: "view" | "cancel" | "reschedule", extra: Record<string, unknown> = {}, credentials = link) {
    if (!credentials) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/events/bookings/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: credentials.ref, token: credentials.token, action, ...extra }),
      });
      const body = await response.json().catch(() => null) as { booking?: Booking; error?: string } | null;
      if (!response.ok || !body?.booking) {
        setError(body?.error ?? "Something went wrong. Please try again.");
        return;
      }
      setBooking(body.booking);
      setMode("none");
      if (action === "cancel") setNotice("Your booking has been cancelled. We've emailed you and the creator.");
      if (action === "reschedule") setNotice("Your booking has moved. We've emailed you the new time.");
    } catch {
      setError("We couldn't reach CloverLoop. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const credentials = readLink();
    // Keep the private token out of the address bar and browser history.
    window.history.replaceState(null, "", window.location.pathname);
    // Reading the private link from the URL fragment once on load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLink(credentials);
    if (credentials) void call("view", {}, credentials);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (link === undefined || (link && !booking && !error)) {
    return <p className="manage-booking-status"><LoaderCircle className="spin" size={16} aria-hidden="true" /> Loading your booking…</p>;
  }
  if (!link || (!booking && error)) {
    return (
      <section className="manage-booking-card">
        <h1>Booking link not valid</h1>
        <p>{error || "Open the link from your booking email again. If it still doesn't work, contact the creator."}</p>
      </section>
    );
  }
  if (!booking) return null;

  const cutoff = new Date(Date.parse(booking.starts_at) - booking.cancellation_cutoff_hours * 3_600_000);
  // Changes are allowed until the cut-off; the server enforces it too.
  const changeable = booking.booking_status === "confirmed" && cutoff.getTime() > new Date().getTime();

  return (
    <section className="manage-booking-card" aria-live="polite">
      <span className="manage-booking-ref">{booking.booking_reference} · {booking.storefront_name}</span>
      <h1>{booking.title}</h1>
      <p className={`manage-booking-state is-${booking.booking_status}`}>{statusText[booking.booking_status] ?? booking.booking_status}</p>
      {notice ? <p className="manage-booking-notice" role="status">{notice}</p> : null}
      <dl className="manage-booking-details">
        <div><dt>When</dt><dd><CalendarDays size={15} aria-hidden="true" /> {formatInZone(booking.starts_at, booking.timezone, { dateStyle: "full", timeStyle: "short" })}</dd></div>
        <div><dt>Time zone</dt><dd>{timezoneLabel(booking.timezone, new Date(booking.starts_at))}</dd></div>
        <div>
          <dt>Where</dt>
          <dd>
            {booking.format === "in_person"
              ? booking.venue ?? "In person"
              : booking.meeting_url
                ? <a href={booking.meeting_url} target="_blank" rel="noopener noreferrer">{booking.meeting_url}</a>
                : booking.booking_status === "confirmed" ? "Online. Your meeting link will be emailed shortly." : "Online"}
          </dd>
        </div>
        {booking.refund_status === "required" ? <div><dt>Refund</dt><dd>The creator will refund you under their cancellation policy.</dd></div> : null}
      </dl>
      {booking.cancellation_policy ? <p className="manage-booking-policy">Cancellation policy: {booking.cancellation_policy}</p> : null}

      {changeable ? (
        <div className="manage-booking-actions">
          {booking.booking_type === "service" && booking.service_id ? (
            <button type="button" className="events-secondary" onClick={() => setMode(mode === "reschedule" ? "none" : "reschedule")} disabled={busy}>Reschedule</button>
          ) : null}
          <button type="button" className="events-secondary is-danger" onClick={() => setMode(mode === "cancel" ? "none" : "cancel")} disabled={busy}>Cancel booking</button>
        </div>
      ) : booking.booking_status === "confirmed" ? (
        <p className="manage-booking-policy">Online changes closed {booking.cancellation_cutoff_hours} hours before the start. Contact the creator if you need help.</p>
      ) : null}

      {mode === "cancel" ? (
        <div className="manage-booking-panel">
          <label className="events-field">
            <span>Reason <em>Optional</em></span>
            <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <AsyncActionButton
            type="button"
            className="events-pay is-danger"
            pending={busy}
            pendingLabel="Cancelling your booking..."
            onClick={() => void call("cancel", { reason })}
          >
            Yes, cancel my booking
          </AsyncActionButton>
        </div>
      ) : null}
      {mode === "reschedule" && booking.service_id ? (
        <div className="manage-booking-panel">
          <SlotPicker serviceId={booking.service_id} timezone={booking.timezone} busy={busy} actionLabel="Move my booking to this time" onPick={(startsAt) => void call("reschedule", { startsAt })} />
        </div>
      ) : null}
      {error ? <p className="events-error" role="alert">{error}</p> : null}
    </section>
  );
}
