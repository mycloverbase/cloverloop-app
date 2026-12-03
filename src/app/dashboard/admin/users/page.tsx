import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { AdminBackLink, AdminPagination, AdminStatusBadge, storefrontTone } from "@/components/admin/admin-list-ui";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import { requireAdminContext } from "@/lib/admin/server";
import {
  ADMIN_PAGE_SIZE,
  adminDate,
  adminUserQuery,
  adminUserRpcArgs,
  pageCount,
  parseAdminUserFilters,
  parseAdminUsers,
  planLabel,
  STOREFRONT_STATUS_LABELS,
} from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Users | CloverLoop admin",
  robots: { index: false, follow: false },
};

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseAdminUserFilters(await searchParams);
  const { supabase } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_list_users", adminUserRpcArgs(filters));
  if (error) {
    console.error("Could not load users for admin.", { code: error.code });
    throw new Error("Users could not be loaded. Confirm the platform enhancements migration is applied.");
  }
  const list = parseAdminUsers(data);
  const pages = pageCount(list.total);
  const firstShown = list.total ? (filters.page - 1) * ADMIN_PAGE_SIZE + 1 : 0;
  const lastShown = Math.min(filters.page * ADMIN_PAGE_SIZE, list.total);
  const filtered = Boolean(filters.search || filters.plan || filters.storefront || filters.from || filters.to || filters.period || filters.sort !== "newest");
  const plans = Array.from(new Set(["free", "creator", "founding_creator", "pro_creator", ...list.plans, ...(filters.plan ? [filters.plan] : [])]));

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only</span>
          <h1>Users</h1>
          <p>Every registered account, newest first. Open an account to manage its storefront, products and access.</p>
        </div>
      </header>

      <form className="dashboard-card order-filters admin-filters" method="get" role="search" aria-label="Filter users">
        {filters.period ? <input type="hidden" name="period" value="28d" /> : null}
        <label className="order-filter-search">
          <span>Search</span>
          <span className="order-search-input">
            <Search size={16} aria-hidden="true" />
            <input type="search" name="q" defaultValue={filters.search} maxLength={120} placeholder="Name, email or username" />
          </span>
        </label>
        <label>
          <span>Plan</span>
          <select name="plan" defaultValue={filters.plan ?? ""}>
            <option value="">All plans</option>
            {plans.map((plan) => <option key={plan} value={plan}>{planLabel(plan)}</option>)}
          </select>
        </label>
        <label>
          <span>Storefront</span>
          <select name="storefront" defaultValue={filters.storefront ?? ""}>
            <option value="">Any storefront</option>
            <option value="published">Published</option>
            <option value="unpublished">Unpublished</option>
            <option value="draft">Draft</option>
            <option value="deletion_pending">Deletion pending</option>
            <option value="none">No storefront</option>
          </select>
        </label>
        {filters.period ? null : (
          <>
            <label><span>Signed up from</span><input type="date" name="from" defaultValue={filters.from ?? ""} /></label>
            <label><span>Signed up to</span><input type="date" name="to" defaultValue={filters.to ?? ""} /></label>
          </>
        )}
        <label>
          <span>Sort</span>
          <select name="sort" defaultValue={filters.sort}>
            <option value="newest">Newest sign-ups</option>
            <option value="oldest">Oldest sign-ups</option>
            <option value="name_asc">Name (A–Z)</option>
            <option value="email_asc">Email (A–Z)</option>
          </select>
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
          {filtered ? <Link className="button button-secondary" href="/dashboard/admin/users">Clear</Link> : null}
        </div>
      </form>
      {filters.period ? (
        <p className="admin-period-chip">
          Signed up in the last 28 days, matching the overview card ·{" "}
          <Link href={`/dashboard/admin/users${adminUserQuery(filters, { period: null, page: 1 })}`}>Show everyone</Link>
        </p>
      ) : null}

      {list.users.length ? (
        <section className="dashboard-card order-list-card" aria-labelledby="admin-users-title">
          <div className="order-list-heading">
            <h2 id="admin-users-title">{filtered ? "Matching accounts" : "All accounts"}</h2>
            <span>{firstShown.toLocaleString("en-IN")}–{lastShown.toLocaleString("en-IN")} of {list.total.toLocaleString("en-IN")}</span>
          </div>
          <div className="admin-table-scroll">
            <table className="order-table admin-users-table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Username</th>
                  <th scope="col">Signed up</th>
                  <th scope="col">Plan / fee</th>
                  <th scope="col">Storefront</th>
                  <th scope="col" className="is-numeric">Products</th>
                  <th scope="col">Account</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {list.users.map((user) => (
                  <tr key={user.id}>
                    <td data-label="User">
                      <strong>{user.name || "—"}</strong>
                      <span className="order-muted">{user.email}</span>
                    </td>
                    <td data-label="Username">{user.username ? `@${user.username}` : "—"}</td>
                    <td data-label="Signed up"><time dateTime={user.createdAt}>{adminDate(user.createdAt, true)}</time></td>
                    <td data-label="Plan / fee">
                      <div className="admin-user-plan">
                        <AdminStatusBadge tone={user.planKey === "founding_creator" ? "good" : "neutral"}>
                          {planLabel(user.planKey)}
                        </AdminStatusBadge>
                        <span className="admin-user-plan-fee">{user.platformFeePercentage}% platform fee</span>
                        {user.founderStatus === "expired" ? (
                          <span className="admin-user-plan-note">Founding Creator benefit expired</span>
                        ) : null}
                      </div>
                    </td>
                    <td data-label="Storefront">
                      <AdminStatusBadge tone={storefrontTone(user.storefrontStatus)}>
                        {STOREFRONT_STATUS_LABELS[user.storefrontStatus] ?? user.storefrontStatus}
                      </AdminStatusBadge>
                    </td>
                    <td data-label="Products" className="is-numeric">{user.productCount.toLocaleString("en-IN")}</td>
                    <td data-label="Account">
                      {user.isAdmin ? <AdminStatusBadge tone="neutral">Admin</AdminStatusBadge> : (
                        <AdminStatusBadge tone={user.accountStatus === "active" ? "good" : "bad"}>
                          {user.accountStatus === "active" ? "Active" : "Deactivated"}
                        </AdminStatusBadge>
                      )}
                    </td>
                    <td data-label="Manage" className="admin-row-actions"><Link href={`/dashboard/admin/users/${user.id}`}>Manage</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination
            page={filters.page}
            pages={pages}
            label="User pages"
            href={(page) => `/dashboard/admin/users${adminUserQuery(filters, { page })}`}
          />
        </section>
      ) : (
        <section className="dashboard-card order-empty">
          <h2>No accounts match</h2>
          <p>Try another search or filter.</p>
        </section>
      )}
    </div>
  );
}
