"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AdminManageResult } from "@/app/dashboard/admin/manage-actions";
import { AsyncActionButton } from "@/components/pending-action-button";

/**
 * A button that opens a confirmation dialog for an admin action. High-impact actions ask for a
 * reason and a typed confirmation word; the server action checks both again.
 */
export function AdminConfirmAction({
  label,
  title,
  consequences,
  submitLabel,
  action,
  fields = {},
  requireReason = false,
  confirmWord,
  danger = false,
}: {
  label: string;
  title: string;
  consequences: string[];
  submitLabel: string;
  action: (formData: FormData) => Promise<AdminManageResult>;
  fields?: Record<string, string>;
  requireReason?: boolean;
  confirmWord?: string;
  danger?: boolean;
}) {
  const router = useRouter();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [word, setWord] = useState("");
  const [result, setResult] = useState<AdminManageResult | null>(null);
  const [pending, startTransition] = useTransition();
  const ready = (!requireReason || reason.trim().length > 0) && (!confirmWord || word.trim().toUpperCase() === confirmWord);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(async () => {
      const outcome = await action(data);
      setResult(outcome);
      if (outcome.ok) {
        setOpen(false);
        setReason("");
        setWord("");
        router.refresh();
      }
    });
  }

  return (
    <>
      <button
        type="button"
        className={`button ${danger ? "admin-danger-button" : "button-secondary"}`}
        onClick={() => {
          setResult(null);
          setOpen(true);
        }}
      >
        {label}
      </button>
      {result && !open ? (
        <p className={`dashboard-message ${result.ok ? "dashboard-message-success" : "dashboard-message-error"} admin-action-result`} role="status">
          {result.message}
        </p>
      ) : null}
      <dialog ref={dialogRef} className="admin-confirm-dialog" aria-labelledby={`${id}-title`} onClose={() => setOpen(false)}>
        <form onSubmit={submit}>
          <h2 id={`${id}-title`}>{title}</h2>
          <ul className="admin-confirm-consequences">
            {consequences.map((line) => <li key={line}>{line}</li>)}
          </ul>
          {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          {requireReason ? (
            <label className="dashboard-field">
              <span>Reason <em>Saved in the audit log</em></span>
              <textarea name="reason" rows={3} maxLength={500} required value={reason} onChange={(event) => setReason(event.target.value)} />
            </label>
          ) : null}
          {confirmWord ? (
            <label className="dashboard-field">
              <span>Type <strong>{confirmWord}</strong> to confirm</span>
              <input name="confirm" autoComplete="off" value={word} onChange={(event) => setWord(event.target.value)} />
            </label>
          ) : null}
          {result && !result.ok ? <p className="dashboard-message dashboard-message-error" role="alert">{result.message}</p> : null}
          <div className="admin-confirm-actions">
            <button type="button" className="button button-secondary" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
            <AsyncActionButton
              type="submit"
              className={`button${danger ? " admin-danger-button" : ""}`}
              disabled={!ready}
              pending={pending}
              pendingLabel={`${submitLabel}...`}
            >
              {submitLabel}
            </AsyncActionButton>
          </div>
        </form>
      </dialog>
    </>
  );
}
