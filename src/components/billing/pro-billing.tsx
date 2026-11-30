import Link from "next/link";
import { BadgeCheck, CreditCard, ReceiptText } from "lucide-react";
import type { CreatorPlanKey } from "@/lib/account/types";
import {
  canCancelSubscription,
  canStartSubscription,
  subscriptionPhase,
  type ProBillingState,
} from "@/lib/billing/subscription-view";
import { CancelProSubscription, SubscribeToProButton } from "@/components/billing/pro-billing-actions";
import "./billing.css";

const planNames: Record<CreatorPlanKey, string> = { free: "Free", creator: "Creator", pro_creator: "Pro Creator" };

function formatDate(value: string | null, withTime = false) {
  if (!value) return null;
  return new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
    timeZone: "Asia/Kolkata",
  });
}

function formatMoney(paise: number, currency = "INR") {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(paise / 100);
}

function addDays(value: string | null, days: number) {
  if (!value) return null;
  return new Date(new Date(value).getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

const paymentLabels = { authorized: "Processing", captured: "Paid", failed: "Failed", refunded: "Refunded" } as const;

export function ProBilling({
  environment,
  available,
  price,
  currentPlan,
  platformFee,
  state,
  reconnectRequired,
}: {
  environment: "test" | "live" | null;
  available: boolean;
  /** Monthly amount Razorpay will charge, formatted, or null when unavailable. */
  price: string | null;
  currentPlan: CreatorPlanKey;
  platformFee: number;
  state: ProBillingState;
  reconnectRequired: boolean;
}) {
  const { subscription, payments, basePlan, billingTestAccount } = state;
  const phase = subscriptionPhase(subscription);
  const returnsTo = basePlan === "creator" ? "Creator plan (4% platform fee)" : "Free plan";
  const periodEnd = formatDate(subscription?.currentPeriodEnd ?? null);
  const graceEnd = formatDate(addDays(subscription?.currentPeriodEnd ?? null, 3));

  return (
    <div className="dashboard-page-content billing-page">
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Plan &amp; billing</span>
          <h1>Billing</h1>
          <p>Your CloverLoop plan and Pro Creator subscription. Storefront sales are paid to your own Razorpay account and aren&apos;t affected by this page.</p>
        </div>
        {environment === "test" ? <span className="order-environment-badge billing-test-badge">Test mode</span> : null}
      </header>

      {environment === "test" ? (
        <p className="dashboard-message dashboard-message-warning" role="status">
          Test mode: use Razorpay test payment details. {billingTestAccount
            ? "This account is marked as a billing test account, so a test subscription unlocks Pro here."
            : "Test subscriptions only unlock Pro for accounts an admin has marked as billing test accounts."}
        </p>
      ) : null}

      <div className="billing-grid">
        <section className="dashboard-card billing-current" aria-labelledby="billing-current-title">
          <span className="dashboard-card-label">Current plan</span>
          <h2 id="billing-current-title">{planNames[currentPlan]}</h2>
          <p className="billing-fee">{platformFee}% CloverLoop platform fee on storefront sales</p>
          {phase === "active" && periodEnd ? <p className="billing-status is-ok">Renews on {periodEnd}</p> : null}
          {phase === "cancelling" && periodEnd ? (
            <p className="billing-status is-warning">
              Pro ends on {periodEnd}. Your account then returns to the {returnsTo}
              {basePlan === "creator" ? ", and you'll be asked to reconnect Razorpay for it." : "."}
            </p>
          ) : null}
          {phase === "payment_failed" ? (
            <p className="billing-status is-danger">
              Your latest Pro payment didn&apos;t go through. Razorpay retries automatically and emails you about it.
              {graceEnd ? ` Pro stays active until ${graceEnd} while the payment is retried.` : ""}
            </p>
          ) : null}
          <Link className="dashboard-text-link" href="/pricing">Compare plans</Link>
        </section>

        <section className="dashboard-card billing-pro" aria-labelledby="billing-pro-title">
          <span className="dashboard-card-label">Pro Creator</span>
          <h2 id="billing-pro-title">
            {price ? <>{price}<small>/month</small></> : "₹2,999/month + GST"}
          </h2>
          <ul className="billing-benefits">
            <li><BadgeCheck size={16} aria-hidden="true" /> 0% CloverLoop platform fee on storefront sales</li>
            <li><BadgeCheck size={16} aria-hidden="true" /> Unlimited paid and free products</li>
            <li><BadgeCheck size={16} aria-hidden="true" /> No cumulative Gross Sales limit</li>
          </ul>
          <p className="billing-fineprint">
            {price
              ? `Razorpay charges ${price} every month until you cancel. `
              : "₹2,999/month plus applicable GST. "}
            Cancel any time; Pro stays active until the end of the period you&apos;ve paid for. Payment-provider charges on your storefront sales are separate.
          </p>

          {!available ? (
            <p className="billing-unavailable" role="status">
              Pro Creator subscriptions aren&apos;t open yet. Contact CloverLoop Support if you&apos;d like early access.
            </p>
          ) : canStartSubscription(subscription) ? (
            <>
              {reconnectRequired ? (
                <p className="billing-note">
                  After upgrading, reconnect Razorpay from the dashboard so your storefront can take payments at the 0% fee.
                  Checkout pauses until you reconnect.
                </p>
              ) : null}
              <SubscribeToProButton
                label={phase === "checkout_pending" ? "Continue to payment" : `Subscribe to Pro Creator${price ? ` · ${price}/month` : ""}`}
              />
            </>
          ) : phase === "cancelling" ? (
            <p className="billing-note">You can subscribe again after {periodEnd ?? "the current period ends"}.</p>
          ) : canCancelSubscription(subscription) ? (
            <CancelProSubscription endsOn={periodEnd} returnsTo={returnsTo} reconnectAfter={basePlan === "creator"} />
          ) : null}
        </section>
      </div>

      <section className="dashboard-card billing-history" aria-labelledby="billing-history-title">
        <div className="billing-history-heading">
          <span aria-hidden="true"><ReceiptText size={18} /></span>
          <h2 id="billing-history-title">Billing history</h2>
        </div>
        {payments.length ? (
          <table className="billing-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Payment ID</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => (
                <tr key={payment.paymentId}>
                  <td>{formatDate(payment.paidAt ?? payment.createdAt, true)}</td>
                  <td>{formatMoney(payment.amountPaise, payment.currency)}</td>
                  <td><span className={`billing-payment-status is-${payment.status}`}>{paymentLabels[payment.status]}</span></td>
                  <td className="billing-mono">{payment.paymentId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="billing-empty">
            <CreditCard size={16} aria-hidden="true" /> No Pro Creator payments yet. Razorpay emails a receipt for every charge.
          </p>
        )}
      </section>
    </div>
  );
}
