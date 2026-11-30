"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { setCheersEnabledAction } from "@/app/dashboard/gifts/actions";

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
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        className={`gifts-switch${enabled ? " is-on" : ""}`}
        onClick={() => void toggle()}
        disabled={busy}
      >
        <span aria-hidden="true" />
        {busy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : null}
        {enabled ? "Shown on your storefront" : "Hidden from your storefront"}
      </button>
      {message ? <p className="dashboard-message" role="status" aria-live="polite">{message}</p> : null}
    </div>
  );
}
