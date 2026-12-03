"use client";

import { LoaderCircle } from "lucide-react";
import { useFormStatus } from "react-dom";
import { useState } from "react";
import type { ButtonHTMLAttributes } from "react";

type AsyncActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-busy"> & {
  pending: boolean;
  pendingLabel: string;
};

export function AsyncActionButton({
  pending,
  pendingLabel,
  disabled,
  children,
  ...buttonProps
}: AsyncActionButtonProps) {
  return (
    <button {...buttonProps} disabled={disabled || pending} aria-busy={pending}>
      {pending ? (
        <>
          <LoaderCircle className="spin" size={16} aria-hidden="true" />
          <span aria-live="polite">{pendingLabel}</span>
        </>
      ) : children}
    </button>
  );
}

type PendingSubmitButtonProps = Omit<AsyncActionButtonProps, "pending">;

export function PendingSubmitButton(props: PendingSubmitButtonProps) {
  const { pending } = useFormStatus();
  return <AsyncActionButton {...props} type="submit" pending={pending} />;
}

type PendingNavigationSubmitButtonProps = Omit<
  AsyncActionButtonProps,
  "pending" | "type"
>;

export function PendingNavigationSubmitButton({
  pendingLabel,
  onClick,
  ...buttonProps
}: PendingNavigationSubmitButtonProps) {
  const [pending, setPending] = useState(false);
  return (
    <AsyncActionButton
      {...buttonProps}
      type="submit"
      pending={pending}
      pendingLabel={pendingLabel}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setPending(true);
      }}
    />
  );
}
