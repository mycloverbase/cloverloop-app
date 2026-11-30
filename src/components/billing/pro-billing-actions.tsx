"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cancelProSubscriptionAction } from "@/app/dashboard/billing/actions";
import { loadCheckoutScript } from "@/components/storefront/paid-product-checkout";

type SubscribeResponse = {
  subscriptionId: string;
  keyId: string;
  planName: string;
  prefill: { email: string };
};

type SubscriptionCheckoutResult = {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
};

type SubscriptionCheckout = new (options: {
  key: string;
  subscription_id: string;
  name: string;
  description: string;
  prefill: { email: string };
  theme: { color: string };
  handler: (result: SubscriptionCheckoutResult) => void;
  modal: { ondismiss: () => void };
}) => { open: () => void };

function errorMessage(value: unknown, fallback: string) {
  return value && typeof value === "object" && "error" in value && typeof value.error === "string"
    ? value.error
    : fallback;
}

function isSubscribeResponse(value: unknown): value is SubscribeResponse {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return typeof body.subscriptionId === "string" && typeof body.keyId === "string" && typeof body.planName === "string";
}

export function SubscribeToProButton({ label, disabled = false }: { label: string; disabled?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function confirmPayment(result: SubscriptionCheckoutResult) {
    setMessage("Confirming your payment with Razorpay…");
    try {
      const response = await fetch("/api/billing/pro/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentId: result.razorpay_payment_id,
          subscriptionId: result.razorpay_subscription_id,
          signature: result.razorpay_signature,
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      const status = body && typeof body === "object" && "status" in body ? body.status : null;
      setMessage(
        response.ok && status === "active"
          ? "Pro Creator is active. Thank you!"
          : response.ok
            ? "Payment received. Razorpay is still activating your subscription; this page will update shortly."
            : errorMessage(body, "Your payment is being confirmed. Refresh the page in a moment."),
      );
    } catch {
      setMessage("Your payment is being confirmed. Refresh the page in a moment.");
    } finally {
      router.refresh();
      // Webhooks can lag a few seconds behind Checkout; refresh once more.
      window.setTimeout(() => router.refresh(), 5000);
    }
  }

  async function subscribe() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/billing/pro/subscribe", { method: "POST" });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok || !isSubscribeResponse(body)) {
        setMessage(errorMessage(body, "Your subscription could not be started. Please try again."));
        if (response.status === 409) router.refresh();
        return;
      }
      if (!(await loadCheckoutScript()) || !window.Razorpay) {
        setMessage("Razorpay Checkout could not be loaded. Check your connection and try again.");
        return;
      }
      const Checkout = window.Razorpay as unknown as SubscriptionCheckout;
      new Checkout({
        key: body.keyId,
        subscription_id: body.subscriptionId,
        name: "CloverLoop",
        description: `${body.planName} · billed monthly`,
        prefill: body.prefill,
        theme: { color: "#1b4332" },
        handler: (result) => void confirmPayment(result),
        modal: { ondismiss: () => setMessage("Checkout closed. You haven't been charged.") },
      }).open();
    } catch {
      setMessage("We couldn't reach CloverLoop. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="billing-action">
      <button type="button" className="button" onClick={() => void subscribe()} disabled={busy || disabled}>
        {busy ? <><LoaderCircle className="spin" size={16} aria-hidden="true" /> Opening checkout…</> : label}
      </button>
      {message ? <p className="dashboard-message" role="status" aria-live="polite">{message}</p> : null}
    </div>
  );
}

export function CancelProSubscription({
  endsOn,
  returnsTo,
  reconnectAfter = false,
}: {
  endsOn: string | null;
  returnsTo: string;
  /** Returning to the 4% Creator plan needs a Razorpay reconnection. */
  reconnectAfter?: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function cancel() {
    setBusy(true);
    setMessage("");
    try {
      const result = await cancelProSubscriptionAction();
      setMessage(result.message);
      if (result.ok) {
        setConfirming(false);
        router.refresh();
      }
    } catch {
      setMessage("Your subscription could not be cancelled right now. Please try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="billing-cancel">
      {confirming ? (
        <div className="billing-cancel-confirm" role="alertdialog" aria-labelledby="billing-cancel-title">
          <strong id="billing-cancel-title">Cancel Pro Creator?</strong>
          <p>
            You won&apos;t be charged again. Pro stays active{endsOn ? ` until ${endsOn}` : " until the end of this billing period"},
            then your account returns to the {returnsTo}.
            {reconnectAfter ? " You'll be asked to reconnect Razorpay for that plan before taking new payments." : ""}
          </p>
          <div className="billing-cancel-buttons">
            <button type="button" className="button button-secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Keep Pro
            </button>
            <button type="button" className="button billing-danger" onClick={() => void cancel()} disabled={busy}>
              {busy ? <><LoaderCircle className="spin" size={16} aria-hidden="true" /> Cancelling…</> : "Cancel subscription"}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="billing-cancel-link" onClick={() => setConfirming(true)}>
          Cancel subscription
        </button>
      )}
      {message ? <p className="dashboard-message" role="status" aria-live="polite">{message}</p> : null}
    </div>
  );
}
