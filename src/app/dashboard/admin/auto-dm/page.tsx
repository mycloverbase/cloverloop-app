import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { AdminBackLink, AdminPagination } from "@/components/admin/admin-list-ui";
import { PendingNavigationSubmitButton } from "@/components/pending-action-button";
import { WaitlistStatusSelect } from "@/components/admin/waitlist-status-select";
import { requireAdminContext } from "@/lib/admin/server";
import {
  ADMIN_PAGE_SIZE,
  adminDate,
  adminWaitlistQuery,
  pageCount,
  parseAdminWaitlist,
  parseAdminWaitlistFilters,
  planLabel,
} from "@/lib/admin/management";

export const metadata: Metadata = {
  title: "Auto DM waitlist | CloverLoop admin",
  robots: { index: false, follow: false },
};

export default async function AdminAutoDmWaitlistPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseAdminWaitlistFilters(await searchParams);
  const { supabase } = await requireAdminContext();
  const { data, error } = await supabase.rpc("admin_list_auto_dm_waitlist", {
    p_search: filters.search || null,
    p_status: filters.status,
    p_limit: ADMIN_PAGE_SIZE,
    p_offset: (filters.page - 1) * ADMIN_PAGE_SIZE,
  });
  if (error) {
    console.error("Could not load the Auto DM waitlist for admin.", { code: error.code });
    throw new Error("The Auto DM waitlist could not be loaded. Confirm the platform enhancements migration is applied.");
  }
  const list = parseAdminWaitlist(data);
  const filtered = Boolean(filters.search || filters.status);

  return (
    <div className="dashboard-page-content admin-management">
      <AdminBackLink />
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Admin-only</span>
          <h1>Auto DM waitlist</h1>
          <p>{list.total.toLocaleString("en-IN")} {list.total === 1 ? "creator" : "creators"} {filtered ? "match" : "have joined"}, on any plan. Auto DM isn&apos;t live, so nothing is sent from Instagram.</p>
        </div>
      </header>

      <form className="dashboard-card order-filters admin-filters" method="get" role="search" aria-label="Filter the waitlist">
        <label className="order-filter-search">
          <span>Search</span>
          <span className="order-search-input">
            <Search size={16} aria-hidden="true" />
            <input type="search" name="q" defaultValue={filters.search} maxLength={120} placeholder="Creator, email or Instagram username" />
          </span>
        </label>
        <label>
          <span>Status</span>
          <select name="status" defaultValue={filters.status ?? ""}>
            <option value="">All statuses</option>
            <option value="waiting">Waiting</option>
            <option value="invited">Invited</option>
            <option value="declined">Declined</option>
          </select>
        </label>
        <div className="order-filter-actions">
          <PendingNavigationSubmitButton className="button" pendingLabel="Applying filters...">Apply</PendingNavigationSubmitButton>
          {filtered ? <Link className="button button-secondary" href="/dashboard/admin/auto-dm">Clear</Link> : null}
        </div>
      </form>

      {list.entries.length ? (
        <section className="dashboard-card order-list-card" aria-label="Waitlist registrations">
          <div className="admin-table-scroll">
            <table className="order-table">
              <thead>
                <tr>
                  <th scope="col">Creator</th>
                  <th scope="col">Plan</th>
                  <th scope="col">Instagram</th>
                  <th scope="col">Use case</th>
                  <th scope="col">Joined</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {list.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td data-label="Creator">
                      <Link href={`/dashboard/admin/users/${entry.creatorId}`}><strong>{entry.creatorName}</strong></Link>
                      <span className="order-muted">{entry.email}</span>
                    </td>
                    <td data-label="Plan">
                      {planLabel(entry.planKey)}
                      {entry.foundingCreator ? <span className="order-muted">Founding Creator</span> : null}
                    </td>
                    <td data-label="Instagram">
                      <a className="admin-link-external" href={`https://www.instagram.com/${encodeURIComponent(entry.instagramUsername)}/`} target="_blank" rel="noopener noreferrer nofollow">
                        @{entry.instagramUsername}
                      </a>
                    </td>
                    <td data-label="Use case"><span className="admin-use-case">{entry.useCase ?? "—"}</span></td>
                    <td data-label="Joined"><time dateTime={entry.createdAt}>{adminDate(entry.createdAt, true)}</time></td>
                    <td data-label="Status"><WaitlistStatusSelect entryId={entry.id} status={entry.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination
            page={filters.page}
            pages={pageCount(list.total)}
            label="Waitlist pages"
            href={(page) => `/dashboard/admin/auto-dm${adminWaitlistQuery(filters, { page })}`}
          />
        </section>
      ) : (
        <section className="dashboard-card order-empty">
          <h2>{filtered ? "No registrations match" : "No registrations yet"}</h2>
          <p>{filtered ? "Try another search." : "Creators can join from Auto DM in their dashboard."}</p>
        </section>
      )}
    </div>
  );
}
