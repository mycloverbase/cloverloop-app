import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import {
  setAccountStatusAction,
  setProductPublishedAction,
  setStorefrontPublishedAction,
} from "@/app/dashboard/admin/manage-actions";
import { AdminConfirmAction } from "@/components/admin/admin-confirm-action";
import { AdminBackLink, AdminStatusBadge, storefrontTone } from "@/components/admin/admin-list-ui";
import { requireAdminContext } from "@/lib/admin/server";
import { adminDate, adminMoney, planLabel, STOREFRONT_STATUS_LABELS } from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Manage account | CloverLoop admin",
  robots: { index: false, follow: false },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type AdminUser = {
  id: string;
  email: string | null;
  created_at: string;
  name: string;
  is_admin: boolean;
  plan_key: string;
  founder_status: "active" | "expired" | null;
  platform_fee_percentage: number;
  account_status: "active" | "deactivated";
  account_status_reason: string | null;
  account_status_changed_at: string | null;
  marketing_emails: boolean;
  storefront: {
    id: string;
    username: string;
    store_name: string;
    status: string;
    published_at: string | null;
    first_published_at: string | null;
    admin_unpublished_at: string | null;
    admin_unpublished_reason: string | null;
  } | null;
  products: {
    id: string;
    name: string;
    is_free: boolean;
    price_paise: number;
    is_active: boolean;
    created_at: string;
    admin_unpublished_at: string | null;
    admin_unpublished_reason: string | null;
    paid_orders: number;
  }[];
  audit: {
    action: string;
    target_type: string | null;
    target_id: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
    admin_email: string | null;
  }[];
};

const auditLabels: Record<string, string> = {
  account_deactivated: "Account deactivated",
  account_reactivated: "Account reactivated",
  auth_sign_in_blocked: "Sign-in blocked",
  auth_sign_in_restored: "Sign-in restored",
  product_unpublished: "Product unpublished",
  product_lock_lifted: "Product lock lifted",
  storefront_unpublished: "Storefront unpublished",
  storefront_lock_lifted: "Storefront lock lifted",
  auto_dm_waitlist_status: "Auto DM waitlist status changed",
};

function lockReason(reason: string | null): string {
  if (reason === "account_deactivated") return "the account was deactivated";
  return reason ? `“${reason}”` : "no reason recorded";
}

export default async function AdminUserPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  if (!UUID.test(userId)) notFound();
  const { supabase, user: admin } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_get_user", { p_user_id: userId });
  if (error) {
    console.error("Could not load an account for admin.", { code: error.code });
    throw new Error("The account could not be loaded. Please try again.");
  }
  if (!data) notFound();
  const account = data as AdminUser;
  const store = account.storefront;
  const manageable = !account.is_admin && account.id !== admin.id;
  const accountAction = setAccountStatusAction.bind(null, account.id);

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink href="/dashboard/admin/users" label="Users" />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only · Manage account</span>
          <h1>{account.name || account.email || "Account"}</h1>
          <p>{account.email} · signed up {adminDate(account.created_at, true)}</p>
        </div>
        {account.is_admin ? <AdminStatusBadge tone="neutral">Admin</AdminStatusBadge> : (
          <AdminStatusBadge tone={account.account_status === "active" ? "good" : "bad"}>
            {account.account_status === "active" ? "Active" : "Deactivated"}
          </AdminStatusBadge>
        )}
      </header>

      <div className="admin-user-grid">
        <div>
          <section className="dashboard-card" aria-labelledby="admin-storefront-title">
            <h2 id="admin-storefront-title" className="admin-card-title">Storefront</h2>
            {store ? (
              <>
                <dl className="admin-detail-list">
                  <div><dt>Store</dt><dd>{store.store_name}</dd></div>
                  <div>
                    <dt>URL</dt>
                    <dd>
                      {store.status === "published" ? (
                        <a className="admin-link-external" href={`/${encodeURIComponent(store.username)}`} target="_blank" rel="noopener noreferrer">
                          cloverloop.in/{store.username} <ExternalLink size={13} aria-hidden="true" />
                        </a>
                      ) : `cloverloop.in/${store.username} (offline)`}
                    </dd>
                  </div>
                  <div>
                    <dt>Status</dt>
                    <dd><AdminStatusBadge tone={storefrontTone(store.status)}>{STOREFRONT_STATUS_LABELS[store.status] ?? store.status}</AdminStatusBadge></dd>
                  </div>
                  <div><dt>First published</dt><dd>{adminDate(store.first_published_at)}</dd></div>
                </dl>
                {store.admin_unpublished_at ? (
                  <p className="admin-lock-note">
                    Locked by an admin on {adminDate(store.admin_unpublished_at, true)}: {lockReason(store.admin_unpublished_reason)}.
                    The creator can&apos;t republish it until the lock is lifted.
                  </p>
                ) : null}
                {manageable ? (
                  <div className="admin-card-actions">
                    {store.admin_unpublished_at ? (
                      store.admin_unpublished_reason === "account_deactivated" && account.account_status === "deactivated" ? null : (
                        <AdminConfirmAction
                          label="Lift storefront lock"
                          title="Lift the storefront lock?"
                          consequences={[
                            "The creator will be able to republish their storefront from their dashboard.",
                            "The storefront stays offline until they do.",
                          ]}
                          submitLabel="Lift lock"
                          fields={{ published: "true" }}
                          action={setStorefrontPublishedAction.bind(null, account.id, store.id)}
                        />
                      )
                    ) : (
                      <AdminConfirmAction
                        label="Unpublish storefront"
                        title={`Unpublish cloverloop.in/${store.username}?`}
                        consequences={[
                          "The public storefront and its product pages return 404 immediately, so no new purchases can be made.",
                          "The creator keeps their account, products, orders and payouts, and can't republish until you lift the lock.",
                          "Buyers keep their download links. Nothing is deleted.",
                        ]}
                        submitLabel="Unpublish storefront"
                        fields={{ published: "false" }}
                        requireReason
                        confirmWord="UNPUBLISH"
                        danger
                        action={setStorefrontPublishedAction.bind(null, account.id, store.id)}
                      />
                    )}
                  </div>
                ) : null}
              </>
            ) : <p className="order-muted">This account hasn&apos;t created a storefront.</p>}
          </section>

          <section className="dashboard-card" aria-labelledby="admin-products-title">
            <h2 id="admin-products-title" className="admin-card-title">Products ({account.products.length})</h2>
            {account.products.length ? (
              <ul className="admin-product-list">
                {account.products.map((product) => (
                  <li key={product.id}>
                    <div>
                      <strong>{product.name}</strong>
                      <span className="admin-product-meta">
                        {product.is_free ? "Lead Magnet" : adminMoney(product.price_paise)} · {product.is_active ? "Live" : "Not live"}
                        {" · "}{product.paid_orders.toLocaleString("en-IN")} paid {product.paid_orders === 1 ? "order" : "orders"}
                        {product.admin_unpublished_at ? ` · locked by admin: ${lockReason(product.admin_unpublished_reason)}` : ""}
                      </span>
                    </div>
                    {manageable ? (
                      <div className="admin-product-actions">
                        {product.admin_unpublished_at ? (
                          <AdminConfirmAction
                            label="Lift lock"
                            title={`Lift the lock on “${product.name}”?`}
                            consequences={["The creator will be able to make this product live again. It stays unpublished until they do."]}
                            submitLabel="Lift lock"
                            fields={{ published: "true" }}
                            action={setProductPublishedAction.bind(null, account.id, product.id)}
                          />
                        ) : (
                          <AdminConfirmAction
                            label="Unpublish"
                            title={`Unpublish “${product.name}”?`}
                            consequences={[
                              "The product is removed from the storefront and new purchases are blocked immediately.",
                              "Past orders, payment records and buyers' existing download links are kept.",
                              "The creator can't make it live again until you lift the lock.",
                            ]}
                            submitLabel="Unpublish product"
                            fields={{ published: "false" }}
                            requireReason
                            danger
                            action={setProductPublishedAction.bind(null, account.id, product.id)}
                          />
                        )}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <p className="order-muted">No products.</p>}
          </section>
        </div>

        <div>
          <section className="dashboard-card" aria-labelledby="admin-account-title">
            <h2 id="admin-account-title" className="admin-card-title">Account</h2>
            <dl className="admin-detail-list">
              <div>
                <dt>Plan</dt>
                <dd>
                  <div className="admin-user-plan">
                    <AdminStatusBadge tone={account.plan_key === "founding_creator" ? "good" : "neutral"}>
                      {planLabel(account.plan_key)}
                    </AdminStatusBadge>
                    <span className="admin-user-plan-fee">{account.platform_fee_percentage}% platform fee</span>
                    {account.founder_status === "expired" ? (
                      <span className="admin-user-plan-note">Founding Creator benefit expired</span>
                    ) : null}
                  </div>
                </dd>
              </div>
              <div><dt>Marketing emails</dt><dd>{account.marketing_emails ? "Opted in" : "Not opted in"}</dd></div>
              <div><dt>Status</dt><dd>{account.account_status === "active" ? "Active" : `Deactivated ${adminDate(account.account_status_changed_at, true)}`}</dd></div>
              {account.account_status === "deactivated" && account.account_status_reason ? (
                <div><dt>Reason</dt><dd>{account.account_status_reason}</dd></div>
              ) : null}
            </dl>
            {manageable ? (
              <div className="admin-card-actions">
                {account.account_status === "active" ? (
                  <AdminConfirmAction
                    label="Remove user"
                    title="Deactivate this account?"
                    consequences={[
                      "The creator is signed out and can't sign in again. Their storefront goes offline.",
                      "Nothing is deleted: orders, payments, Razorpay references, buyers' downloads, reviews and the audit trail are kept.",
                      "You can reactivate the account later from this page.",
                    ]}
                    submitLabel="Deactivate account"
                    fields={{ status: "deactivated" }}
                    requireReason
                    confirmWord="DEACTIVATE"
                    danger
                    action={accountAction}
                  />
                ) : (
                  <AdminConfirmAction
                    label="Reactivate account"
                    title="Reactivate this account?"
                    consequences={[
                      "The creator can sign in again.",
                      "The storefront stays offline until the creator republishes it.",
                    ]}
                    submitLabel="Reactivate"
                    fields={{ status: "active" }}
                    action={accountAction}
                  />
                )}
              </div>
            ) : (
              <p className="order-muted">{account.is_admin ? "Admin accounts can't be changed here." : "You can't change your own account here."}</p>
            )}
          </section>

          <section className="dashboard-card" aria-labelledby="admin-audit-title">
            <h2 id="admin-audit-title" className="admin-card-title">Admin activity</h2>
            {account.audit.length ? (
              <ol className="admin-audit">
                {account.audit.map((entry, index) => (
                  <li key={`${entry.created_at}-${index}`}>
                    <strong>{auditLabels[entry.action] ?? entry.action}</strong>
                    {typeof entry.metadata?.reason === "string" && entry.metadata.reason ? <span>Reason: {entry.metadata.reason}</span> : null}
                    <time dateTime={entry.created_at}>{adminDate(entry.created_at, true)}{entry.admin_email ? ` · ${entry.admin_email}` : ""}</time>
                  </li>
                ))}
              </ol>
            ) : <p className="order-muted">No admin actions yet.</p>}
          </section>
          <p className="order-muted">
            <Link href={`/dashboard/admin/orders?q=${encodeURIComponent(store?.username ?? account.email ?? "")}`}>View this creator&apos;s orders</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
