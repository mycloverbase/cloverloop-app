"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { disconnectGoogleCalendarAction } from "@/app/dashboard/events/actions";

export function GoogleCalendarDisconnect() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <div className="events-calendar-disconnect">
      {confirming ? (
        <>
          <p className="order-muted">New online sessions will need a meeting link on the service, and busy times won&apos;t be checked.</p>
          <button
            type="button"
            className="button billing-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const result = await disconnectGoogleCalendarAction().catch(() => ({ ok: false, message: "Please try again." }));
              setBusy(false);
              setMessage(result.message);
              router.refresh();
            }}
          >
            Disconnect
          </button>
          <button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>Keep connected</button>
        </>
      ) : (
        <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Disconnect</button>
      )}
      {message ? <p className="dashboard-message" role="status">{message}</p> : null}
    </div>
  );
}
