"use client";

import { PendingSubmitButton } from "@/components/pending-action-button";

export function RazorpayActionButton({
  className,
  disabled = false,
  label,
  pendingLabel,
}: {
  className: string;
  disabled?: boolean;
  label: string;
  pendingLabel: string;
}) {
  return (
    <PendingSubmitButton
      className={className}
      disabled={disabled}
      pendingLabel={pendingLabel}
    >
      {label}
    </PendingSubmitButton>
  );
}
