"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setWaitlistStatusAction } from "@/app/dashboard/admin/manage-actions";

export function WaitlistStatusSelect({ entryId, status }: { entryId: string; status: string }) {
  const router = useRouter();
  const [value, setValue] = useState(status);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  return (
    <span className="admin-waitlist-status">
      <select
        aria-label="Waitlist status"
        value={value}
        disabled={pending}
        onChange={(event) => {
          const next = event.target.value;
          const previous = value;
          setValue(next);
          const data = new FormData();
          data.set("status", next);
          startTransition(async () => {
            const result = await setWaitlistStatusAction(entryId, data);
            setMessage(result.ok ? "" : result.message);
            if (!result.ok) setValue(previous);
            else router.refresh();
          });
        }}
      >
        <option value="waiting">Waiting</option>
        <option value="invited">Invited</option>
        <option value="declined">Declined</option>
      </select>
      {message ? <small className="order-muted is-warning" role="alert">{message}</small> : null}
    </span>
  );
}
