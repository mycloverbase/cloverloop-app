"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { setCheersEnabledAction } from "@/app/dashboard/gifts/actions";
import { AsyncActionButton } from "@/components/pending-action-button";

export function CheerSettingsToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function toggle() {
    setBusy(true);
    setMessage("");
    try {
      const result = await setCheersEnabledAction(!enabled);
      setMessage(result.message);
      if (result.ok) router.refresh();
    } catch {
      setMessage("Your setting couldn't be saved. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gifts-toggle">
      <AsyncActionButton
        type="button"
        role="switch"
        aria-checked={enabled}
        className={`gifts-switch${enabled ? " is-on" : ""}`}
        onClick={() => void toggle()}
        pending={busy}
        pendingLabel="Saving storefront setting..."
      >
        <span aria-hidden="true" />
        {enabled ? "Shown on your storefront" : "Hidden from your storefront"}
      </AsyncActionButton>
      {message ? <p className="dashboard-message" role="status" aria-live="polite">{message}</p> : null}
    </div>
  );
}
