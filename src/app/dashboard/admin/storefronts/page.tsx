import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink, Search } from "lucide-react";
import { AdminBackLink, AdminPagination, AdminStatusBadge, storefrontTone } from "@/components/admin/admin-list-ui";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import { requireAdminContext } from "@/lib/admin/server";
import {
  ADMIN_PAGE_SIZE,
  adminDate,
  adminStorefrontQuery,
  pageCount,
  parseAdminStorefrontFilters,
  parseAdminStorefronts,
  STOREFRONT_STATUS_LABELS,
} from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Storefronts | CloverLoop admin",
  robots: { index: false, follow: false },
};

export default async function AdminStorefrontsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseAdminStorefrontFilters(await searchParams);
  const { supabase } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_list_storefronts", {
    p_search: filters.search || null,
    p_status: filters.status === "all" ? null : filters.status,
    p_sort: filters.sort,
    p_limit: ADMIN_PAGE_SIZE,
    p_offset: (filters.page - 1) * ADMIN_PAGE_SIZE,
  });
  if (error) {
    console.error("Could not load storefronts for admin.", { code: error.code });
    throw new Error("Storefronts could not be loaded. Confirm the platform enhancements migration is applied.");
  }
  const list = parseAdminStorefronts(data);
  const pages = pageCount(list.total);
  const filtered = Boolean(filters.search || filters.status !== "published" || filters.sort !== "published_desc");

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only</span>
          <h1>{filters.status === "published" ? "Published storefronts" : "Storefronts"}</h1>
          <p>
            {list.total.toLocaleString("en-IN")} {filters.status === "published" ? "storefronts are live right now" : "storefronts match"}.
            Open a storefront to see it as buyers do, or inspect the creator to manage it.
          </p>
        </div>
      </header>

      <form className="dashboard-card order-filters admin-filters" method="get" role="search" aria-label="Filter storefronts">
        <label className="order-filter-search">
          <span>Search</span>
          <span className="order-search-input">
            <Search size={16} aria-hidden="true" />
            <input type="search" name="q" defaultValue={filters.search} maxLength={120} placeholder="Creator, store name, username or email" />
          </span>
        </label>
        <label>
          <span>Status</span>
          <select name="status" defaultValue={filters.status}>
            <option value="published">Published</option>
            <option value="unpublished">Unpublished</option>
            <option value="draft">Draft</option>
            <option value="deletion_pending">Deletion pending</option>
            <option value="all">All statuses</option>
          </select>
        </label>
        <label>
          <span>Sort</span>
          <select name="sort" defaultValue={filters.sort}>
            <option value="published_desc">Recently published</option>
            <option value="published_asc">Oldest published</option>
            <option value="signup_desc">Newest creators</option>
            <option value="name_asc">Creator name (A–Z)</option>
            <option value="products_desc">Most products</option>
          </select>
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
          {filtered ? <Link className="button button-secondary" href="/dashboard/admin/storefronts">Clear</Link> : null}
        </div>
      </form>

      {list.storefronts.length ? (
        <section className="dashboard-card order-list-card" aria-label="Storefronts">
          <div className="admin-table-scroll">
            <table className="order-table">
              <thead>
                <tr>
                  <th scope="col">Creator</th>
                  <th scope="col">Storefront</th>
                  <th scope="col">Signed up</th>
                  <th scope="col">Published</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="is-numeric">Products</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {list.storefronts.map((store) => (
                  <tr key={store.id}>
                    <td data-label="Creator">
                      <strong>{store.creatorName}</strong>
                      <span className="order-muted">@{store.username}</span>
                    </td>
                    <td data-label="Storefront">
                      {store.status === "published" ? (
                        <a className="admin-link-external" href={`/${encodeURIComponent(store.username)}`} target="_blank" rel="noopener noreferrer">
                          cloverloop.in/{store.username} <ExternalLink size={13} aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="order-muted">cloverloop.in/{store.username} (offline)</span>
                      )}
                    </td>
                    <td data-label="Signed up">{adminDate(store.signupAt)}</td>
                    <td data-label="Published">{adminDate(store.publishedAt ?? store.firstPublishedAt)}</td>
                    <td data-label="Status">
                      <AdminStatusBadge tone={storefrontTone(store.status)}>{STOREFRONT_STATUS_LABELS[store.status] ?? store.status}</AdminStatusBadge>
                      {store.adminLocked ? <span className="order-muted is-warning">Locked by admin</span> : null}
                    </td>
                    <td data-label="Products" className="is-numeric">{store.productCount.toLocaleString("en-IN")}</td>
                    <td className="admin-row-actions"><Link href={`/dashboard/admin/users/${store.userId}`}>Inspect</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination
            page={filters.page}
            pages={pages}
            label="Storefront pages"
            href={(page) => `/dashboard/admin/storefronts${adminStorefrontQuery(filters, { page })}`}
          />
        </section>
      ) : (
        <section className="dashboard-card order-empty">
          <h2>No storefronts match</h2>
          <p>Try another search or status.</p>
        </section>
      )}
    </div>
  );
}
