"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { disconnectGoogleCalendarAction } from "@/app/dashboard/events/actions";
import { AsyncActionButton } from "@/components/pending-action-button";

export function GoogleCalendarDisconnect() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const busyRef = useRef(false);
  return (
    <div className="events-calendar-disconnect">
      {confirming ? (
        <>
          <p className="order-muted">New online sessions will need a meeting link on the service, and busy times won&apos;t be checked.</p>
          <AsyncActionButton
            type="button"
            className="button billing-danger"
            pending={busy}
            pendingLabel="Disconnecting calendar..."
            onClick={async () => {
              if (busyRef.current) return;
              busyRef.current = true;
              setBusy(true);
              try {
                const result = await disconnectGoogleCalendarAction();
                setMessage({ ok: result.ok, text: result.message });
                if (result.ok) router.refresh();
              } catch (error) {
                console.error("Could not disconnect Google Calendar.", error);
                setMessage({ ok: false, text: "Google Calendar could not be disconnected. Please try again." });
              } finally {
                busyRef.current = false;
                setBusy(false);
              }
            }}
          >
            Disconnect
          </AsyncActionButton>
          <button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>Keep connected</button>
        </>
      ) : (
        <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Disconnect</button>
      )}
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
