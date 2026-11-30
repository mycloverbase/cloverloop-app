"use client";

import { CalendarCheck, LoaderCircle, Ticket } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { loadCheckoutScript } from "@/components/storefront/paid-product-checkout";
import { SlotPicker } from "@/components/events/slot-picker";
import { formatInZone, timezoneLabel } from "@/lib/events/time";

type Hold = {
  bookingId: string;
  bookingReference: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency: string;
  publicKey: string;
  title: string;
  storefrontName: string;
};

type OrderCheckout = new (options: {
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

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

function isHold(value: unknown): value is Hold {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return typeof body.bookingId === "string" && typeof body.razorpayOrderId === "string" && typeof body.publicKey === "string";
}

/**
 * Pay-to-book checkout for a ticketed event (kind = "event") or a one-to-one session
 * (kind = "service", after picking a slot). Confirmation is verified on the server.
 */
export function BookingCheckout({
  kind,
  id,
  pricePaise,
  timezone,
  available,
  unavailableReason,
  cancellationPolicy,
}: {
  kind: "event" | "service";
  id: string;
  pricePaise: number;
  timezone: string;
  available: boolean;
  unavailableReason?: string;
  cancellationPolicy: string;
}) {
  const tokenRef = useRef<{ token: string; key: string } | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ reference: string; status: string } | null>(null);
  const [slotKey, setSlotKey] = useState(0);

  const tokenFor = (key: string) => {
    if (!tokenRef.current || tokenRef.current.key !== key) tokenRef.current = { token: crypto.randomUUID(), key };
    return tokenRef.current.token;
  };

  async function confirm(hold: Hold, token: string, paymentId: string) {
    setBusy(true);
    try {
      const response = await fetch("/api/events/bookings/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId: hold.bookingId, checkoutToken: token, razorpayPaymentId: paymentId }),
      });
      const body: unknown = await response.json().catch(() => null);
      const status = body && typeof body === "object" && "status" in body ? String(body.status) : "pending";
      setDone({ reference: hold.bookingReference, status });
      tokenRef.current = null;
    } catch {
      setDone({ reference: hold.bookingReference, status: "pending" });
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (kind === "service" && !slot) {
      setError("Pick a time first.");
      return;
    }
    setError("");
    setBusy(true);
    const token = tokenFor(`${kind}:${id}:${slot ?? ""}:${email.trim().toLowerCase()}`);
    try {
      const response = await fetch("/api/events/book", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, startsAt: slot, customerName: name, customerEmail: email, checkoutToken: token }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok || !isHold(body)) {
        const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
        setError(typeof record.error === "string" ? record.error : "Your booking couldn't be started. Please try again.");
        if (record.code === "slot_unavailable" || record.code === "hold_expired") {
          setSlot(null);
          setSlotKey((key) => key + 1);
          tokenRef.current = null;
        }
        return;
      }
      if (!(await loadCheckoutScript()) || !window.Razorpay) {
        setError("Razorpay Checkout could not be loaded. Check your connection and try again.");
        return;
      }
      const Checkout = window.Razorpay as unknown as OrderCheckout;
      const checkout = new Checkout({
        key: body.publicKey,
        amount: body.amountPaise,
        currency: body.currency,
        name: body.storefrontName,
        description: body.title.slice(0, 255),
        order_id: body.razorpayOrderId,
        prefill: { name, email },
        theme: { color: "#1b4332" },
        handler: (result) => void confirm(body, token, result.razorpay_payment_id),
        modal: { ondismiss: () => setError("Checkout closed. Your place is held for 15 minutes if you want to try again.") },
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
    const confirmed = done.status === "confirmed";
    return (
      <section className="events-booking-done" aria-live="polite">
        <CalendarCheck size={26} aria-hidden="true" />
        <h2>{confirmed ? "You're booked!" : done.status === "refund_required" ? "We couldn't confirm your place" : "Payment received"}</h2>
        <p>
          {confirmed
            ? `Booking ${done.reference} is confirmed. Your confirmation${kind === "service" ? " and calendar invitation" : ""} is on its way to ${email}.`
            : done.status === "refund_required"
              ? "Your payment arrived after the last place was taken. The creator has been asked to refund you, and we've emailed you the details."
              : `Razorpay is confirming your payment. Booking ${done.reference} will be confirmed by email shortly.`}
        </p>
      </section>
    );
  }

  if (!available) {
    return <p className="events-unavailable" role="status">{unavailableReason ?? "Booking isn't available right now."}</p>;
  }

  return (
    <form className="events-booking-form" onSubmit={submit} noValidate>
      {kind === "service" ? (
        <div className="events-booking-step">
          <span className="events-booking-step-label">1. Choose a time</span>
          <SlotPicker key={slotKey} serviceId={id} timezone={timezone} onPick={(value) => { setSlot(value); setError(""); }} selected={slot} />
          {slot ? <p className="events-slot-chosen">Selected: {formatInZone(slot, timezone, { dateStyle: "full", timeStyle: "short" })} ({timezoneLabel(timezone, new Date(slot))})</p> : null}
        </div>
      ) : null}
      <div className="events-booking-step">
        {kind === "service" ? <span className="events-booking-step-label">2. Your details</span> : null}
        <label className="events-field">
          <span>Full name</span>
          <input value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="events-field">
          <span>Email</span>
          <input type="email" value={email} maxLength={254} autoComplete="email" onChange={(e) => setEmail(e.target.value)} required />
          <small>Your confirmation{kind === "service" ? ", calendar invitation and meeting link" : " and joining details"} are sent here.</small>
        </label>
      </div>
      {error ? <p className="events-error" role="alert">{error}</p> : null}
      <button type="submit" className="events-pay" disabled={busy}>
        {busy ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <Ticket size={17} aria-hidden="true" />}
        {busy ? " Please wait…" : ` Pay ${money(pricePaise)} and book`}
      </button>
      <p className="events-fineprint">
        Paid securely through Razorpay to the creator. {kind === "event" ? "One ticket per booking. " : ""}
        {cancellationPolicy ? `Cancellation policy: ${cancellationPolicy}` : ""}
      </p>
    </form>
  );
}
