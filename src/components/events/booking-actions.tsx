"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  cancelBookingAction,
  markBookingRefundedAction,
  rescheduleBookingAction,
  retryMeetingAction,
} from "@/app/dashboard/events/actions";
import { SlotPicker } from "@/components/events/slot-picker";
import { AsyncActionButton } from "@/components/pending-action-button";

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
  const busyRef = useRef(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(action: () => Promise<{ ok: boolean; message: string }>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok) {
        setMode("none");
        router.refresh();
      }
    } catch (error) {
      console.error("Could not update the event booking.", error);
      setMessage({ ok: false, text: "Something went wrong. Please try again." });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="events-booking-actions">
      {status === "confirmed" && meetingStatus === "failed" ? (
        <AsyncActionButton
          type="button"
          className="button"
          pending={busy}
          pendingLabel="Retrying meeting link..."
          onClick={() => void run(() => retryMeetingAction(bookingId))}
        >
          Retry meeting link
        </AsyncActionButton>
      ) : null}
      {refundStatus === "required" ? (
        <AsyncActionButton
          type="button"
          className="button"
          pending={busy}
          pendingLabel="Updating refund status..."
          onClick={() => void run(() => markBookingRefundedAction(bookingId))}
        >
          I&apos;ve refunded this in Razorpay
        </AsyncActionButton>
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
          <AsyncActionButton
            type="button"
            className="button billing-danger"
            pending={busy}
            pendingLabel="Cancelling booking..."
            onClick={() => void run(() => cancelBookingAction(bookingId, reason))}
          >
            Cancel booking
          </AsyncActionButton>
        </div>
      ) : null}
      {mode === "reschedule" && serviceId ? (
        <div className="events-action-panel">
          <SlotPicker serviceId={serviceId} timezone={timezone} onPick={(startsAt) => void run(() => rescheduleBookingAction(bookingId, startsAt))} busy={busy} actionLabel="Move booking here" />
        </div>
      ) : null}
      {message ? (
        <p
          className={`dashboard-message ${message.ok ? "dashboard-message-success" : "dashboard-message-error"}`}
          role={message.ok ? "status" : "alert"}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
