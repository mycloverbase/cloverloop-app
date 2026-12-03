import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { AdminBackLink, AdminPagination, AdminStatusBadge } from "@/components/admin/admin-list-ui";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import { requireAdminContext } from "@/lib/admin/server";
import { formatRupeesCeilingFromPaise } from "@/lib/money";
import {
  ADMIN_PAGE_SIZE,
  adminDate,
  adminMoney,
  adminOrderQuery,
  adminOrderRpcArgs,
  pageCount,
  parseAdminOrderBook,
  parseAdminOrderFilters,
} from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Order book | CloverLoop admin",
  robots: { index: false, follow: false },
};

const statusTone = { paid: "good", pending: "neutral", failed: "bad" } as const;

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseAdminOrderFilters(await searchParams);
  const { supabase } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_list_orders", adminOrderRpcArgs(filters));
  if (error) {
    console.error("Could not load the admin order book.", { code: error.code });
    throw new Error("The order book could not be loaded. Confirm the platform enhancements migration is applied.");
  }
  const book = parseAdminOrderBook(data);
  const pages = pageCount(book.total);
  const firstShown = book.total ? (filters.page - 1) * ADMIN_PAGE_SIZE + 1 : 0;
  const lastShown = Math.min(filters.page * ADMIN_PAGE_SIZE, book.total);
  const sales = filters.view === "sales";
  const filtered = Boolean(filters.search || filters.status || filters.from || filters.to || filters.period || filters.environment === "test");
  const netPaise = book.summary.grossSalesPaise - book.summary.platformCommissionPaise;

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only</span>
          <h1>{sales ? "Gross sales" : "Order book"}</h1>
          <p>
            {sales
              ? "Paid, captured product orders across every creator, by payment date. Pending and failed checkouts are excluded."
              : "Every product order across all creators, with buyers, products and Razorpay references."}
          </p>
        </div>
        {filters.environment === "test" ? <span className="order-environment-badge">Test mode</span> : null}
      </header>

      <form className="dashboard-card order-filters admin-filters" method="get" role="search" aria-label="Filter orders">
        {sales ? <input type="hidden" name="view" value="sales" /> : null}
        {filters.period ? <input type="hidden" name="period" value="28d" /> : null}
        <label className="order-filter-search">
          <span>Search</span>
          <span className="order-search-input">
            <Search size={16} aria-hidden="true" />
            <input type="search" name="q" defaultValue={filters.search} maxLength={120} placeholder="Order, buyer, creator, product or pay_ ID" />
          </span>
        </label>
        {sales ? null : (
          <label>
            <span>Payment status</span>
            <select name="status" defaultValue={filters.status ?? ""}>
              <option value="">All statuses</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
            </select>
          </label>
        )}
        {filters.period ? null : (
          <>
            <label><span>From</span><input type="date" name="from" defaultValue={filters.from ?? ""} /></label>
            <label><span>To</span><input type="date" name="to" defaultValue={filters.to ?? ""} /></label>
          </>
        )}
        <label>
          <span>Sort</span>
          <select name="sort" defaultValue={filters.sort}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="amount_desc">Highest amount</option>
            <option value="amount_asc">Lowest amount</option>
          </select>
        </label>
        <label>
          <span>Mode</span>
          <select name="env" defaultValue={filters.environment}>
            <option value="live">Live</option>
            <option value="test">Test</option>
          </select>
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
          {filtered ? <Link className="button button-secondary" href={sales ? "/dashboard/admin/orders?view=sales" : "/dashboard/admin/orders"}>Clear</Link> : null}
        </div>
      </form>
      {filters.period ? (
        <p className="admin-period-chip">
          Last 28 days, matching the overview card ·{" "}
          <Link href={`/dashboard/admin/orders${adminOrderQuery(filters, { period: null, page: 1 })}`}>Show all dates</Link>
        </p>
      ) : null}

      <section className="admin-summary" aria-label="Totals for these filters">
        <article className="dashboard-card">
          <span className="dashboard-card-label">Gross sales</span>
          <strong>{formatRupeesCeilingFromPaise(book.summary.grossSalesPaise)}</strong>
          <small>Paid and captured orders only, each counted once.</small>
        </article>
        <article className="dashboard-card">
          <span className="dashboard-card-label">Platform revenue</span>
          <strong>{formatRupeesCeilingFromPaise(book.summary.platformCommissionPaise)}</strong>
          <small>CloverLoop commission at each order&apos;s snapshot rate.</small>
        </article>
        <article className="dashboard-card">
          <span className="dashboard-card-label">Creator earnings</span>
          <strong>{formatRupeesCeilingFromPaise(netPaise)}</strong>
          <small>Gross sales minus platform commission, before Razorpay fees.</small>
        </article>
        <article className="dashboard-card">
          <span className="dashboard-card-label">Orders</span>
          <strong>{book.summary.paidOrders.toLocaleString("en-IN")} paid</strong>
          <small>
            {book.summary.pendingOrders.toLocaleString("en-IN")} pending · {book.summary.failedOrders.toLocaleString("en-IN")} failed
          </small>
        </article>
      </section>

      {book.orders.length ? (
        <section className="dashboard-card order-list-card" aria-labelledby="admin-orders-title">
          <div className="order-list-heading">
            <h2 id="admin-orders-title">{filtered ? "Matching orders" : "All orders"}</h2>
            <span>{firstShown.toLocaleString("en-IN")}–{lastShown.toLocaleString("en-IN")} of {book.total.toLocaleString("en-IN")}</span>
          </div>
          <div className="admin-table-scroll">
            <table className="order-table">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Creator</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Products</th>
                  <th scope="col" className="is-numeric">Total</th>
                  <th scope="col">Payment</th>
                </tr>
              </thead>
              <tbody>
                {book.orders.map((order) => (
                  <tr key={order.id}>
                    <td data-label="Order">
                      <Link className="order-number-link" href={`/dashboard/admin/orders/${order.id}`}>{order.orderNumber}</Link>
                      <time dateTime={order.createdAt}>{adminDate(sales ? order.paidAt : order.createdAt, true)}</time>
                    </td>
                    <td data-label="Creator">
                      <Link href={`/dashboard/admin/users/${order.creatorId}`}><strong>{order.creatorName}</strong></Link>
                      {order.storefrontUsername ? <span className="order-muted">@{order.storefrontUsername}</span> : null}
                    </td>
                    <td data-label="Customer">
                      <strong>{order.customerName || "Buyer"}</strong>
                      <span className="order-muted">{order.customerEmail}</span>
                    </td>
                    <td data-label="Products">
                      <span className="order-products">{order.products[0] ?? "—"}</span>
                      {order.products.length > 1 ? <span className="order-muted">+{order.products.length - 1} more</span> : null}
                    </td>
                    <td data-label="Total" className="is-numeric"><strong>{adminMoney(order.amountPaise)}</strong></td>
                    <td data-label="Payment">
                      <AdminStatusBadge tone={statusTone[order.orderStatus]}>
                        {order.orderStatus === "paid" ? "Paid" : order.orderStatus === "pending" ? "Pending" : "Failed"}
                      </AdminStatusBadge>
                      {order.razorpayPaymentId ? <span className="order-muted admin-mono">{order.razorpayPaymentId}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination
            page={filters.page}
            pages={pages}
            label="Order pages"
            href={(page) => `/dashboard/admin/orders${adminOrderQuery(filters, { page })}`}
          />
        </section>
      ) : (
        <section className="dashboard-card order-empty">
          <h2>{filtered ? "No orders match these filters" : "No orders yet"}</h2>
          <p>{filtered ? "Try a wider date range or clear the search." : "Orders appear here as soon as buyers check out."}</p>
        </section>
      )}
      <p className="order-muted">
        Refunds for product orders are issued by creators in their own Razorpay dashboards and aren&apos;t recorded on CloverLoop,
        so gross sales here are before any refunds.
      </p>
    </div>
  );
}
