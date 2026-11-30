"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  cancelBookingAction,
  markBookingRefundedAction,
  rescheduleBookingAction,
  retryMeetingAction,
} from "@/app/dashboard/events/actions";
import { SlotPicker } from "@/components/events/slot-picker";

export function BookingActions({
  bookingId,
  status,
  refundStatus,
  meetingStatus,
  serviceId,
  timezone,
}: {
  bookingId: string;
  status: string;
  refundStatus: string;
  meetingStatus: string;
  serviceId: string | null;
  timezone: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"none" | "cancel" | "reschedule">("none");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(action: () => Promise<{ ok: boolean; message: string }>) {
    setBusy(true);
    setMessage(null);
    const result = await action().catch(() => ({ ok: false, message: "Something went wrong. Please try again." }));
    setBusy(false);
    setMessage({ ok: result.ok, text: result.message });
    if (result.ok) {
      setMode("none");
      router.refresh();
    }
  }

  return (
    <div className="events-booking-actions">
      {status === "confirmed" && meetingStatus === "failed" ? (
        <button type="button" className="button" disabled={busy} onClick={() => void run(() => retryMeetingAction(bookingId))}>Retry meeting link</button>
      ) : null}
      {refundStatus === "required" ? (
        <button type="button" className="button" disabled={busy} onClick={() => void run(() => markBookingRefundedAction(bookingId))}>
          I&apos;ve refunded this in Razorpay
        </button>
      ) : null}
      {status === "confirmed" && serviceId ? (
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => setMode(mode === "reschedule" ? "none" : "reschedule")}>Reschedule</button>
      ) : null}
      {status === "confirmed" ? (
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => setMode(mode === "cancel" ? "none" : "cancel")}>Cancel booking</button>
      ) : null}

      {mode === "cancel" ? (
        <div className="events-action-panel">
          <label className="events-field">
            <span>Message to the customer</span>
            <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. I'm unwell and need to cancel" />
          </label>
          <p className="order-muted">The customer is emailed and the calendar event is removed. Issue any refund due from Razorpay.</p>
          <button type="button" className="button billing-danger" disabled={busy} onClick={() => void run(() => cancelBookingAction(bookingId, reason))}>
            {busy ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : null} Cancel booking
          </button>
        </div>
      ) : null}
      {mode === "reschedule" && serviceId ? (
        <div className="events-action-panel">
          <SlotPicker serviceId={serviceId} timezone={timezone} onPick={(startsAt) => void run(() => rescheduleBookingAction(bookingId, startsAt))} busy={busy} actionLabel="Move booking here" />
        </div>
      ) : null}
      {message ? <p className={`dashboard-message ${message.ok ? "dashboard-message-success" : "dashboard-message-error"}`} role="status">{message.text}</p> : null}
    </div>
  );
}
