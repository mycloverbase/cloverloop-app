import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminBackLink, AdminStatusBadge } from "@/components/admin/admin-list-ui";
import { requireAdminContext } from "@/lib/admin/server";
import { adminDate, adminMoney, planLabel } from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Order | CloverLoop admin",
  robots: { index: false, follow: false },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type OrderItem = {
  product_id: string | null;
  name: string;
  unit_price_paise: number;
  original_price_paise: number | null;
  quantity: number;
  line_total_paise: number;
  delivery_status: string;
  entitlement_status: string | null;
  download_count: number | null;
  max_downloads: number | null;
  expires_at: string | null;
};

type AdminOrder = {
  id: string;
  order_number: string | null;
  environment: string;
  creator_id: string;
  creator_name: string | null;
  creator_email: string | null;
  storefront_username: string | null;
  customer_name: string | null;
  customer_email: string;
  amount_paise: number;
  subtotal_paise: number | null;
  order_status: string;
  payment_status: string;
  fulfillment_status: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  razorpay_account_id: string | null;
  creator_plan_key: string | null;
  platform_commission_rate: number | string;
  platform_commission_amount_paise: number;
  created_at: string;
  paid_at: string | null;
  items: OrderItem[];
};

export default async function AdminOrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  if (!UUID.test(orderId)) notFound();
  const { supabase } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_get_order", { p_order_id: orderId });
  if (error) {
    console.error("Could not load an order for admin.", { code: error.code });
    throw new Error("The order could not be loaded. Please try again.");
  }
  if (!data) notFound();
  const order = data as AdminOrder;
  const tone = order.order_status === "paid" ? "good" : order.order_status === "failed" ? "bad" : "neutral";

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink href="/dashboard/admin/orders" label="Order book" />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only · {order.environment === "test" ? "Test mode" : "Live"}</span>
          <h1>Order {order.order_number ?? order.id.slice(0, 8).toUpperCase()}</h1>
          <p>Placed {adminDate(order.created_at, true)}{order.paid_at ? ` · paid ${adminDate(order.paid_at, true)}` : ""}</p>
        </div>
        <AdminStatusBadge tone={tone}>{order.order_status} · {order.payment_status}</AdminStatusBadge>
      </header>

      <div className="admin-user-grid">
        <div>
          <section className="dashboard-card" aria-labelledby="admin-order-items">
            <h2 id="admin-order-items" className="admin-card-title">Products</h2>
            <ul className="admin-product-list">
              {order.items.map((item, index) => (
                <li key={`${item.product_id ?? "item"}-${index}`}>
                  <div>
                    <strong>{item.name}</strong>
                    <span className="admin-product-meta">
                      {item.quantity} × {adminMoney(item.unit_price_paise)}
                      {item.original_price_paise && item.original_price_paise > item.unit_price_paise ? ` (was ${adminMoney(item.original_price_paise)})` : ""}
                      {" · "}delivery {item.delivery_status}
                      {item.entitlement_status ? ` · download ${item.entitlement_status}, ${item.download_count ?? 0}/${item.max_downloads ?? "∞"} used` : ""}
                    </span>
                  </div>
                  <strong>{adminMoney(item.line_total_paise)}</strong>
                </li>
              ))}
            </ul>
          </section>
          <section className="dashboard-card" aria-labelledby="admin-order-money">
            <h2 id="admin-order-money" className="admin-card-title">Amounts</h2>
            <dl className="admin-detail-list">
              <div><dt>Total paid</dt><dd><strong>{adminMoney(order.amount_paise)}</strong></dd></div>
              <div><dt>Platform commission</dt><dd>{adminMoney(order.platform_commission_amount_paise)} ({Number(order.platform_commission_rate)}%)</dd></div>
              <div><dt>Creator earnings</dt><dd>{adminMoney(order.amount_paise - order.platform_commission_amount_paise)} before Razorpay fees</dd></div>
              <div><dt>Plan at checkout</dt><dd>{order.creator_plan_key ? planLabel(order.creator_plan_key) : "—"}</dd></div>
            </dl>
          </section>
        </div>
        <div>
          <section className="dashboard-card" aria-labelledby="admin-order-people">
            <h2 id="admin-order-people" className="admin-card-title">People</h2>
            <dl className="admin-detail-list">
              <div><dt>Customer</dt><dd>{order.customer_name || "Buyer"}<br />{order.customer_email}</dd></div>
              <div>
                <dt>Creator</dt>
                <dd>
                  <Link href={`/dashboard/admin/users/${order.creator_id}`}>{order.creator_name || "Creator"}</Link>
                  {order.creator_email ? <><br />{order.creator_email}</> : null}
                  {order.storefront_username ? <><br />@{order.storefront_username}</> : null}
                </dd>
              </div>
            </dl>
          </section>
          <section className="dashboard-card" aria-labelledby="admin-order-refs">
            <h2 id="admin-order-refs" className="admin-card-title">Razorpay references</h2>
            <dl className="admin-detail-list">
              <div><dt>Payment ID</dt><dd className="admin-mono">{order.razorpay_payment_id ?? "—"}</dd></div>
              <div><dt>Order ID</dt><dd className="admin-mono">{order.razorpay_order_id ?? "—"}</dd></div>
              <div><dt>Creator account</dt><dd className="admin-mono">{order.razorpay_account_id ?? "—"}</dd></div>
              <div><dt>Fulfilment</dt><dd>{order.fulfillment_status}</dd></div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
