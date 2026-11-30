"use client";

import { Heart, LoaderCircle } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { loadCheckoutScript } from "@/components/storefront/paid-product-checkout";
import {
  CHEER_MESSAGE_MAX,
  CHEER_NAME_MAX,
  CHEER_PRESETS_PAISE,
  parseCheerAmount,
} from "@/lib/cheers/amount";
import "./cheers.css";

type Choice = (typeof CHEER_PRESETS_PAISE)[number] | "custom";

type CheckoutOrder = {
  cheerId: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency: string;
  publicKey: string;
  storefrontName: string;
};

type CheerCheckout = new (options: {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; email: string };
  theme: { color: string };
  handler: (result: { razorpay_payment_id: string }) => void;
  modal: { ondismiss: () => void };
}) => { open: () => void; on: (event: "payment.failed", handler: () => void) => void };

const rupees = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100);

function isOrder(value: unknown): value is CheckoutOrder {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return typeof body.cheerId === "string" && typeof body.razorpayOrderId === "string" &&
    typeof body.publicKey === "string" && typeof body.amountPaise === "number";
}

export function SendCheer({ storefront }: { storefront: { username: string; name: string } }) {
  const ids = useId();
  const tokenRef = useRef<{ token: string; amount: number } | null>(null);
  const [choice, setChoice] = useState<Choice>(10000);
  const [custom, setCustom] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [amountError, setAmountError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ amount: number; confirmed: boolean } | null>(null);

  const customResult = choice === "custom" && custom.trim() ? parseCheerAmount(custom) : null;
  const amountPaise = choice === "custom" ? (customResult?.ok ? customResult.paise : null) : choice;

  function tokenFor(amount: number) {
    if (!tokenRef.current || tokenRef.current.amount !== amount) {
      tokenRef.current = { token: crypto.randomUUID(), amount };
    }
    return tokenRef.current.token;
  }

  async function confirm(order: CheckoutOrder, token: string, paymentId: string) {
    try {
      const response = await fetch("/api/cheers/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cheerId: order.cheerId, checkoutToken: token, razorpayPaymentId: paymentId }),
      });
      const body: unknown = await response.json().catch(() => null);
      const status = body && typeof body === "object" && "status" in body ? body.status : null;
      setDone({ amount: order.amountPaise, confirmed: status === "paid" });
      tokenRef.current = null;
    } catch {
      setDone({ amount: order.amountPaise, confirmed: false });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (choice === "custom") {
      const result = parseCheerAmount(custom);
      if (!result.ok) {
        setAmountError(result.message);
        return;
      }
    }
    if (!amountPaise) return;
    setAmountError("");
    setBusy(true);
    const token = tokenFor(amountPaise);
    try {
      const response = await fetch("/api/cheers/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storefrontUsername: storefront.username,
          amountPaise,
          senderName: anonymous ? "" : name,
          senderEmail: email,
          isAnonymous: anonymous,
          message,
          checkoutToken: token,
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok || !isOrder(body)) {
        const text = body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : "Your cheer couldn't be started. Please try again.";
        const code = body && typeof body === "object" && "code" in body ? body.code : null;
        if (code === "amount_below_minimum" || code === "amount_above_maximum") setAmountError(text);
        else setError(text);
        return;
      }
      if (!(await loadCheckoutScript()) || !window.Razorpay) {
        setError("Razorpay Checkout could not be loaded. Check your connection and try again.");
        return;
      }
      const Checkout = window.Razorpay as unknown as CheerCheckout;
      const checkout = new Checkout({
        key: body.publicKey,
        amount: body.amountPaise,
        currency: body.currency,
        name: body.storefrontName || storefront.name,
        description: "Send a Cheer ✨",
        order_id: body.razorpayOrderId,
        prefill: { name: anonymous ? "" : name, email },
        theme: { color: "#1b4332" },
        handler: (result) => void confirm(body, token, result.razorpay_payment_id),
        modal: { ondismiss: () => setError("Checkout closed. You haven't been charged.") },
      });
      checkout.on("payment.failed", () => setError("The payment didn't go through. You can try again or use another method."));
      checkout.open();
    } catch {
      setError("We couldn't reach CloverLoop. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section className="storefront-section storefront-cheer is-done" id="cheer" aria-live="polite">
        <span className="storefront-cheer-badge" aria-hidden="true"><Heart size={22} /></span>
        <h2>Thank you for the cheer ✨</h2>
        <p>
          {done.confirmed
            ? `Your ${rupees(done.amount)} cheer is on its way to ${storefront.name}.`
            : `Your payment was received. Razorpay is confirming it, and ${storefront.name} will see your ${rupees(done.amount)} cheer shortly.`}
          {email ? " We've emailed you a confirmation." : ""}
        </p>
        <button type="button" className="storefront-cheer-secondary" onClick={() => setDone(null)}>Send another cheer</button>
      </section>
    );
  }

  return (
    <section className="storefront-section storefront-cheer" id="cheer" aria-labelledby={`${ids}-title`}>
      <div className="storefront-cheer-intro">
        <span className="storefront-cheer-badge" aria-hidden="true">✨</span>
        <div>
          <h2 id={`${ids}-title`}>Send a Cheer ✨</h2>
          <p>Loved their work? Send them a little something to show your appreciation.</p>
        </div>
      </div>
      <form className="storefront-cheer-form" onSubmit={submit} noValidate>
        <fieldset className="storefront-cheer-amounts">
          <legend>Choose an amount</legend>
          {CHEER_PRESETS_PAISE.map((preset) => (
            <label key={preset} className={choice === preset ? "is-selected" : ""}>
              <input
                type="radio"
                name="cheer-amount"
                checked={choice === preset}
                onChange={() => { setChoice(preset); setAmountError(""); }}
              />
              {rupees(preset)}
            </label>
          ))}
          <label className={choice === "custom" ? "is-selected" : ""}>
            <input type="radio" name="cheer-amount" checked={choice === "custom"} onChange={() => setChoice("custom")} />
            Any other amount
          </label>
        </fieldset>
        {choice === "custom" ? (
          <div className="storefront-cheer-field">
            <label htmlFor={`${ids}-custom`}>Your amount</label>
            <span className="storefront-cheer-currency">
              <span aria-hidden="true">₹</span>
              <input
                id={`${ids}-custom`}
                inputMode="decimal"
                autoComplete="off"
                value={custom}
                placeholder="500"
                aria-invalid={Boolean(amountError)}
                aria-describedby={amountError ? `${ids}-amount-error` : undefined}
                onChange={(event) => { setCustom(event.target.value); setAmountError(""); }}
                onBlur={() => {
                  if (!custom.trim()) return;
                  const result = parseCheerAmount(custom);
                  setAmountError(result.ok ? "" : result.message);
                }}
              />
            </span>
          </div>
        ) : null}
        {amountError ? <p className="storefront-cheer-error" id={`${ids}-amount-error`} role="alert">{amountError}</p> : null}

        <div className="storefront-cheer-details">
          <div className="storefront-cheer-field">
            <label htmlFor={`${ids}-name`}>Your name <em>Optional</em></label>
            <input
              id={`${ids}-name`}
              value={anonymous ? "" : name}
              maxLength={CHEER_NAME_MAX}
              autoComplete="name"
              disabled={anonymous}
              placeholder={anonymous ? "Sending anonymously" : "How the creator will see you"}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="storefront-cheer-field">
            <label htmlFor={`${ids}-email`}>Email <em>Optional, for your receipt</em></label>
            <input
              id={`${ids}-email`}
              type="email"
              value={email}
              maxLength={254}
              autoComplete="email"
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
        </div>
        <div className="storefront-cheer-field">
          <label htmlFor={`${ids}-message`}>Message <em>Optional</em></label>
          <textarea
            id={`${ids}-message`}
            rows={3}
            value={message}
            maxLength={CHEER_MESSAGE_MAX}
            placeholder="Tell them what you loved"
            onChange={(event) => setMessage(event.target.value)}
          />
          <small className="storefront-cheer-count">{message.length}/{CHEER_MESSAGE_MAX}</small>
        </div>
        <label className="storefront-cheer-anonymous">
          <input type="checkbox" checked={anonymous} onChange={(event) => setAnonymous(event.target.checked)} />
          Send anonymously. The creator will see “Anonymous” instead of your name.
        </label>
        {error ? <p className="storefront-cheer-error" role="alert">{error}</p> : null}
        <button type="submit" className="storefront-cheer-submit" disabled={busy}>
          {busy ? (
            <><LoaderCircle className="spin" size={17} aria-hidden="true" /> Opening checkout…</>
          ) : (
            <><Heart size={17} aria-hidden="true" /> {amountPaise ? `Send ${rupees(amountPaise)} cheer` : "Send a cheer"}</>
          )}
        </button>
        <p className="storefront-cheer-fineprint">
          Paid securely through Razorpay, straight to {storefront.name}. A cheer is a gift, not a purchase, so there&apos;s nothing to download.
        </p>
      </form>
    </section>
  );
}
