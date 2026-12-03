import Link from "next/link";
import { ChevronLeft, ChevronRight, Gift, Lock } from "lucide-react";
import { CheerSettingsToggle } from "@/components/cheers/cheer-settings-toggle";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import {
  GIFTS_PAGE_SIZE,
  giftFiltersQuery,
  giftSenderLabel,
  type GiftFilters,
  type GiftsView,
} from "@/lib/cheers/dashboard";
import "@/components/orders/orders.css";
import "./gifts.css";

const money = (paise: number, currency = "INR") =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(paise / 100);
const date = (value: string) =>
  new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

export function GiftsReceived({
  isPro,
  enabled,
  paymentsReady,
  storefrontUrl,
  view,
  filters,
  environment,
}: {
  isPro: boolean;
  enabled: boolean;
  /** The creator's Razorpay connection can take payments right now. */
  paymentsReady: boolean;
  storefrontUrl: string | null;
  view: GiftsView;
  filters: GiftFilters;
  environment: "test" | "live" | null;
}) {
  const filtered = filters.status !== "paid" || Boolean(filters.from || filters.to);
  const pageCount = Math.max(1, Math.ceil(view.total / GIFTS_PAGE_SIZE));
  const averagePaise = view.summary.paidCount ? Math.round(view.summary.grossPaise / view.summary.paidCount) : 0;

  return (
    <div className="dashboard-page-content gifts-page">
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Send a Cheer ✨</span>
          <h1>Gifts Received</h1>
          <p>Gifts from visitors who loved your work. They&apos;re paid straight to your Razorpay account and kept separate from product orders.</p>
        </div>
        {environment === "test" ? <span className="order-environment-badge">Test mode</span> : null}
      </header>

      <section className={`dashboard-card gifts-setting${isPro ? "" : " is-locked"}`} aria-labelledby="gifts-setting-title">
        <div>
          <span className="dashboard-card-label">{isPro ? "Storefront section" : "Pro Creator feature"}</span>
          <h2 id="gifts-setting-title">
            {isPro ? (enabled ? "Visitors can send you cheers" : "Send a Cheer is switched off") : "Send a Cheer is part of Pro Creator"}
          </h2>
          <p>
            {isPro
              ? "Adds a “Send a Cheer ✨” section to your storefront with ₹50, ₹100 and ₹200 options or any amount from ₹50."
              : "Upgrade to Pro Creator to let visitors support you with a gift. Gifts you've already received stay below."}
          </p>
          {isPro && enabled && !paymentsReady ? (
            <p className="gifts-warning">Your Razorpay connection can&apos;t take payments right now, so the section is hidden until you reconnect.</p>
          ) : null}
          {isPro && enabled && paymentsReady && storefrontUrl ? (
            <Link className="dashboard-text-link" href={`${storefrontUrl}#cheer`} target="_blank" rel="noopener noreferrer">View on your storefront</Link>
          ) : null}
        </div>
        {isPro ? (
          <CheerSettingsToggle enabled={enabled} />
        ) : (
          <Link className="button" href="/dashboard/billing"><Lock size={15} aria-hidden="true" /> Upgrade to Pro</Link>
        )}
      </section>

      <section className="gifts-metrics" aria-label="Gift summary">
        <article className="dashboard-card">
          <span className="dashboard-card-label">Total gifts received</span>
          <strong>{view.summary.paidCount.toLocaleString("en-IN")}</strong>
        </article>
        <article className="dashboard-card">
          <span className="dashboard-card-label">Gross gifting amount</span>
          <strong>{money(view.summary.grossPaise)}</strong>
          {view.summary.paidCount ? <small>Average {money(averagePaise)}</small> : null}
        </article>
        <article className="dashboard-card">
          <span className="dashboard-card-label">Successful gifts</span>
          <strong>
            {view.summary.checkoutCount
              ? `${Math.round((view.summary.paidCount / view.summary.checkoutCount) * 100)}%`
              : "—"}
          </strong>
          <small>{view.summary.paidCount.toLocaleString("en-IN")} of {view.summary.checkoutCount.toLocaleString("en-IN")} checkouts completed</small>
        </article>
      </section>
      {view.summary.commissionPaise > 0 ? (
        <p className="gifts-commission">CloverLoop platform fee on gifts so far: {money(view.summary.commissionPaise)}.</p>
      ) : null}

      <form className="dashboard-card order-filters gifts-filters" method="get" aria-label="Filter gifts">
        <label>
          <span>Status</span>
          <select name="status" defaultValue={filters.status}>
            <option value="paid">Successful</option>
            <option value="unpaid">Not completed</option>
            <option value="all">All</option>
          </select>
        </label>
        <label>
          <span>From</span>
          <input type="date" name="from" defaultValue={filters.from ?? ""} />
        </label>
        <label>
          <span>To</span>
          <input type="date" name="to" defaultValue={filters.to ?? ""} />
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
          {filtered ? <Link className="button button-secondary" href="/dashboard/gifts">Clear</Link> : null}
        </div>
      </form>

      {view.gifts.length ? (
        <section className="dashboard-card order-list-card" aria-labelledby="gift-list-title">
          <div className="order-list-heading">
            <h2 id="gift-list-title">Gift history</h2>
            <span>{view.total.toLocaleString("en-IN")} {view.total === 1 ? "gift" : "gifts"}</span>
          </div>
          <table className="order-table gifts-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">From</th>
                <th scope="col">Message</th>
                <th scope="col" className="is-numeric">Amount</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {view.gifts.map((gift) => (
                <tr key={gift.id}>
                  <td data-label="Date"><time dateTime={gift.paidAt ?? gift.createdAt}>{date(gift.paidAt ?? gift.createdAt)}</time></td>
                  <td data-label="From">
                    <strong className={gift.isAnonymous ? "gifts-anonymous" : ""}>{giftSenderLabel(gift)}</strong>
                    {gift.senderEmail ? <span className="order-muted">{gift.senderEmail}</span> : null}
                  </td>
                  <td data-label="Message">
                    {gift.message ? <p className="gifts-message">{gift.message}</p> : <span className="order-muted">No message</span>}
                  </td>
                  <td data-label="Amount" className="is-numeric"><strong>{money(gift.amountPaise, gift.currency)}</strong></td>
                  <td data-label="Status">
                    <span className={`order-status-badge ${gift.status === "paid" ? "is-paid" : "is-pending"}`}>
                      {gift.status === "paid" ? "Paid" : "Not completed"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pageCount > 1 ? (
            <nav className="order-pagination" aria-label="Gift pages">
              {filters.page > 1 ? (
                <Link className="button button-secondary" href={`/dashboard/gifts${giftFiltersQuery(filters, { page: filters.page - 1 })}`}>
                  <ChevronLeft size={16} aria-hidden="true" /> Previous
                </Link>
              ) : <span />}
              <span>Page {filters.page} of {pageCount}</span>
              {filters.page < pageCount ? (
                <Link className="button button-secondary" href={`/dashboard/gifts${giftFiltersQuery(filters, { page: filters.page + 1 })}`}>
                  Next <ChevronRight size={16} aria-hidden="true" />
                </Link>
              ) : <span />}
            </nav>
          ) : null}
        </section>
      ) : (
        <div className="dashboard-card order-empty">
          <span aria-hidden="true"><Gift size={22} /></span>
          <div>
            <strong>{filtered ? "No gifts match these filters" : "No gifts yet"}</strong>
            <p>
              {filtered
                ? "Try a different status or date range."
                : "When visitors send you a cheer, it appears here with their message. Anonymous gifts show as “Anonymous”."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
