import Link from "next/link";
import { ArrowLeft, Mail, Send } from "lucide-react";
import { resendOrderDownloadLinksAction } from "@/app/dashboard/orders/actions";
import { PendingSubmitButton } from "@/components/pending-action-button";
import {
  RESEND_LIMIT_PER_DAY,
  RESEND_MESSAGES,
  describeOrderDelivery,
  type CreatorOrderDetail as OrderDetail,
  type ResendOutcome,
} from "@/lib/orders/creator-orders";
import { OrderStatusBadge, formatOrderDate, formatOrderMoney } from "@/components/orders/creator-orders";
import "./orders.css";

const emailStatusLabels: Record<string, string> = {
  pending: "Queued",
  processing: "Sending",
  accepted: "Sent",
  delivered: "Delivered",
  failed: "Retrying",
  suppressed: "Blocked by the buyer's email provider",
};

export function CreatorOrderDetail({ order, resend }: { order: OrderDetail; resend?: ResendOutcome }) {
  const notice = resend ? RESEND_MESSAGES[resend] : null;
  const delivery = describeOrderDelivery(order);

  return (
    <div className="dashboard-page-content creator-order-detail">
      <Link className="order-back-link" href="/dashboard/orders">
        <ArrowLeft size={16} aria-hidden="true" /> All orders
      </Link>
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Order</span>
          <h1>{order.orderNumber}</h1>
          <p>
            Placed {formatOrderDate(order.createdAt, true)}
            {order.paidAt ? <> · Paid {formatOrderDate(order.paidAt, true)}</> : null}
          </p>
        </div>
        <div className="order-detail-badges">
          {order.environment === "test" ? <span className="order-environment-badge">Test mode</span> : null}
          <OrderStatusBadge status={order.status} />
        </div>
      </header>

      {notice ? (
        <p className={`dashboard-message dashboard-message-${notice.tone}`} role="status">{notice.text}</p>
      ) : null}

      <div className="order-detail-grid">
        <section className="dashboard-card" aria-labelledby="order-items-title">
          <span className="dashboard-card-label">Purchased</span>
          <h2 id="order-items-title">
            {order.items.length} {order.items.length === 1 ? "product" : "products"}
          </h2>
          <ul className="order-items">
            {order.items.map((item) => {
              const state = delivery.items.get(item.orderItemId) ?? { label: "Pending", tone: "muted" as const };
              return (
                <li key={item.orderItemId}>
                  <div className="order-item-main">
                    <strong>{item.name}</strong>
                    {item.category ? <span className="order-muted">{item.category}</span> : null}
                    <span className={`order-delivery is-${state.tone}`}>{state.label}</span>
                    {item.maxDownloads !== null && item.downloadCount !== null ? (
                      <span className="order-muted">
                        {item.downloadCount} of {item.maxDownloads} downloads used
                        {item.expiresAt ? ` · link expires ${formatOrderDate(item.expiresAt, true)}` : ""}
                      </span>
                    ) : null}
                  </div>
                  <div className="order-item-price">
                    {item.originalPricePaise && item.originalPricePaise > item.unitPricePaise ? (
                      <s>{formatOrderMoney(item.originalPricePaise, order.currency)}</s>
                    ) : null}
                    <strong>{formatOrderMoney(item.lineTotalPaise, order.currency)}</strong>
                  </div>
                </li>
              );
            })}
          </ul>
          <dl className="order-totals">
            <div><dt>Subtotal</dt><dd>{formatOrderMoney(order.subtotalPaise, order.currency)}</dd></div>
            {order.subtotalPaise > order.amountPaise ? (
              <div className="is-discount">
                <dt>Bundle discount</dt>
                <dd>−{formatOrderMoney(order.subtotalPaise - order.amountPaise, order.currency)}</dd>
              </div>
            ) : null}
            <div className="is-total"><dt>Total paid</dt><dd>{formatOrderMoney(order.amountPaise, order.currency)}</dd></div>
            {order.refundAmountPaise ? (
              <div className="is-refund"><dt>Refunded</dt><dd>−{formatOrderMoney(order.refundAmountPaise, order.currency)}</dd></div>
            ) : null}
            {order.platformCommissionPaise !== null && order.orderStatus === "paid" ? (
              <div><dt>CloverLoop fee</dt><dd>{formatOrderMoney(order.platformCommissionPaise, order.currency)}</dd></div>
            ) : null}
          </dl>
        </section>

        <div className="order-detail-side">
          <section className="dashboard-card" aria-labelledby="order-buyer-title">
            <span className="dashboard-card-label">Buyer</span>
            <h2 id="order-buyer-title">{order.customerName || "Buyer"}</h2>
            <a className="order-buyer-email" href={`mailto:${order.customerEmail}`}>
              <Mail size={15} aria-hidden="true" /> {order.customerEmail}
            </a>
          </section>

          <section className="dashboard-card" aria-labelledby="order-delivery-title">
            <span className="dashboard-card-label">Delivery email</span>
            <h2 id="order-delivery-title">
              {order.emailStatus ? emailStatusLabels[order.emailStatus] ?? order.emailStatus : "Not sent yet"}
            </h2>
            {order.emailDeliveredAt ? (
              <p className="order-muted">Delivered {formatOrderDate(order.emailDeliveredAt, true)}</p>
            ) : null}
            {delivery.canResend ? (
              <form action={resendOrderDownloadLinksAction} className="order-resend-form">
                <input type="hidden" name="order_id" value={order.orderId} />
                <PendingSubmitButton
                  className="button button-secondary"
                  disabled={delivery.resendLimitReached}
                  pendingLabel="Sending download links..."
                >
                  <Send size={15} aria-hidden="true" /> Resend download links
                </PendingSubmitButton>
                <p className="order-muted">
                  Emails the buyer the same secure links. Expiry dates and download limits don&apos;t change.
                  {delivery.resendLimitReached
                    ? ` You can resend again 24 hours after the last resend.`
                    : ` Up to ${RESEND_LIMIT_PER_DAY} times every 24 hours.`}
                </p>
              </form>
            ) : null}
          </section>

          <section className="dashboard-card" aria-labelledby="order-payment-title">
            <span className="dashboard-card-label">Payment</span>
            <h2 id="order-payment-title">Razorpay</h2>
            <dl className="order-references">
              {order.razorpayPaymentId ? <div><dt>Payment ID</dt><dd>{order.razorpayPaymentId}</dd></div> : null}
              {order.razorpayOrderId ? <div><dt>Razorpay order</dt><dd>{order.razorpayOrderId}</dd></div> : null}
              <div><dt>CloverLoop order ID</dt><dd>{order.orderId}</dd></div>
            </dl>
          </section>

          {order.activity.length ? (
            <section className="dashboard-card" aria-labelledby="order-activity-title">
              <span className="dashboard-card-label">Activity</span>
              <h2 id="order-activity-title">History</h2>
              <ol className="order-activity">
                {order.activity.map((entry) => (
                  <li key={`${entry.type}-${entry.createdAt}`}>
                    <span>{entry.type === "download_links_resent" ? "Download links resent" : entry.type}</span>
                    <time dateTime={entry.createdAt}>{formatOrderDate(entry.createdAt, true)}</time>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
