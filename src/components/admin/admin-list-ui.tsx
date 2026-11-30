import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import "@/components/orders/orders.css";
import "./admin.css";

export function AdminBackLink({ href = "/dashboard/admin", label = "Admin overview" }: { href?: string; label?: string }) {
  return (
    <Link className="order-back-link" href={href}>
      <ArrowLeft size={15} aria-hidden="true" /> {label}
    </Link>
  );
}

export function AdminPagination({
  page,
  pages,
  href,
  label,
}: {
  page: number;
  pages: number;
  href: (page: number) => string;
  label: string;
}) {
  if (pages <= 1) return null;
  return (
    <nav className="order-pagination" aria-label={label}>
      {page > 1 ? (
        <Link className="button button-secondary" href={href(page - 1)}>
          <ChevronLeft size={16} aria-hidden="true" /> Previous
        </Link>
      ) : <span />}
      <span>Page {page.toLocaleString("en-IN")} of {pages.toLocaleString("en-IN")}</span>
      {page < pages ? (
        <Link className="button button-secondary" href={href(page + 1)}>
          Next <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : <span />}
    </nav>
  );
}

export function AdminStatusBadge({ tone, children }: { tone: "good" | "neutral" | "bad" | "warn"; children: React.ReactNode }) {
  return <span className={`admin-badge is-${tone}`}>{children}</span>;
}

export function storefrontTone(status: string): "good" | "neutral" | "bad" | "warn" {
  if (status === "published") return "good";
  if (status === "deletion_pending") return "bad";
  if (status === "unpublished") return "warn";
  return "neutral";
}
