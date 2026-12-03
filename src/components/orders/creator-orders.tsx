import Link from "next/link";
import { ChevronLeft, ChevronRight, ReceiptText, Search } from "lucide-react";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import {
  ORDER_PAGE_SIZE,
  orderFiltersQuery,
  type CreatorOrderListItem,
  type OrderDisplayStatus,
  type OrderFilters,
} from "@/lib/orders/creator-orders";
import "./orders.css";

const statusLabels: Record<OrderDisplayStatus, string> = {
  paid: "Paid",
  pending: "Pending",
  failed: "Failed",
  refunded: "Refunded",
};

export function formatOrderMoney(paise: number, currency = "INR") {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(paise / 100);
}

export function formatOrderDate(value: string, withTime = false) {
  return new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
    timeZone: "Asia/Kolkata",
  });
}

export function OrderStatusBadge({ status }: { status: OrderDisplayStatus }) {
  return <span className={`order-status-badge is-${status}`}>{statusLabels[status]}</span>;
}

export function CreatorOrders({
  orders,
  total,
  filters,
  environment,
}: {
  orders: CreatorOrderListItem[];
  total: number;
  filters: OrderFilters;
  environment: "live" | "test" | null;
}) {
  const filtered = Boolean(filters.search || filters.status || filters.from || filters.to);
  const firstShown = total ? (filters.page - 1) * ORDER_PAGE_SIZE + 1 : 0;
  const lastShown = Math.min(filters.page * ORDER_PAGE_SIZE, total);
  const pageCount = Math.max(1, Math.ceil(total / ORDER_PAGE_SIZE));

  return (
    <div className="dashboard-page-content creator-orders">
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Sales</span>
          <h1>Orders</h1>
          <p>Every paid checkout from your storefront, with the products bought and how delivery went.</p>
        </div>
        {environment === "test" ? <span className="order-environment-badge">Test mode</span> : null}
      </header>

      {!environment ? (
        <p className="dashboard-message dashboard-message-warning" role="status">
          Payments aren&apos;t configured on CloverLoop yet, so there are no orders to show.
        </p>
      ) : null}

      <form className="dashboard-card order-filters" method="get" role="search" aria-label="Filter orders">
        <label className="order-filter-search">
          <span>Search</span>
          <span className="order-search-input">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              name="q"
              defaultValue={filters.search}
              maxLength={120}
              placeholder="Order number, buyer, email or product"
            />
          </span>
        </label>
        <label>
          <span>Status</span>
          <select name="status" defaultValue={filters.status ?? ""}>
            <option value="">All statuses</option>
            <option value="paid">Paid</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
            <option value="refunded">Refunded</option>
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
          {filtered ? <Link className="button button-secondary" href="/dashboard/orders">Clear</Link> : null}
        </div>
      </form>

      {orders.length ? (
        <section className="dashboard-card order-list-card" aria-labelledby="order-list-title">
          <div className="order-list-heading">
            <h2 id="order-list-title">{filtered ? "Matching orders" : "All orders"}</h2>
            <span>
              {firstShown.toLocaleString("en-IN")}–{lastShown.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}
            </span>
          </div>
          <table className="order-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Buyer</th>
                <th scope="col">Products</th>
                <th scope="col" className="is-numeric">Total</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.orderId}>
                  <td data-label="Order">
                    <Link className="order-number-link" href={`/dashboard/orders/${order.orderId}`}>
                      {order.orderNumber}
                    </Link>
                    <time dateTime={order.createdAt}>{formatOrderDate(order.paidAt ?? order.createdAt, true)}</time>
                  </td>
                  <td data-label="Buyer">
                    <strong>{order.customerName || "Buyer"}</strong>
                    <span className="order-muted">{order.customerEmail}</span>
                  </td>
                  <td data-label="Products">
                    <span className="order-products">{order.products[0]?.name ?? "—"}</span>
                    {order.itemCount > 1 ? (
                      <span className="order-muted">+{order.itemCount - 1} more · {order.itemCount} products</span>
                    ) : null}
                  </td>
                  <td data-label="Total" className="is-numeric">
                    <strong>{formatOrderMoney(order.amountPaise, order.currency)}</strong>
                  </td>
                  <td data-label="Status">
                    <OrderStatusBadge status={order.status} />
                    {order.status === "paid" && order.fulfillmentStatus === "blocked" ? (
                      <span className="order-muted is-warning">Delivery blocked</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pageCount > 1 ? (
            <nav className="order-pagination" aria-label="Order pages">
              {filters.page > 1 ? (
                <Link className="button button-secondary" href={`/dashboard/orders${orderFiltersQuery(filters, { page: filters.page - 1 })}`}>
                  <ChevronLeft size={16} aria-hidden="true" /> Previous
                </Link>
              ) : <span />}
              <span>Page {filters.page} of {pageCount}</span>
              {filters.page < pageCount ? (
                <Link className="button button-secondary" href={`/dashboard/orders${orderFiltersQuery(filters, { page: filters.page + 1 })}`}>
                  Next <ChevronRight size={16} aria-hidden="true" />
                </Link>
              ) : <span />}
            </nav>
          ) : null}
        </section>
      ) : (
        <div className="dashboard-card order-empty">
          <span aria-hidden="true"><ReceiptText size={22} /></span>
          <div>
            <strong>{filtered ? "No orders match these filters" : "No orders yet"}</strong>
            <p>
              {filtered
                ? "Try a different search term, status or date range."
                : "When buyers pay for your products, each order appears here with its products, buyer and delivery status."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
