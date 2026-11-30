"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const tabs = [
  { href: "/dashboard/events", label: "Overview" },
  { href: "/dashboard/events/new", label: "Create event" },
  { href: "/dashboard/events/manage", label: "Manage events" },
  { href: "/dashboard/events/bookings", label: "Bookings" },
  { href: "/dashboard/events/calendar", label: "Calendar" },
  { href: "/dashboard/events/analytics", label: "Analytics" },
];

export function EventsSubnav() {
  const pathname = usePathname();
  return (
    <nav className="events-subnav" aria-label="Events">
      {tabs.map((tab) => {
        const active = tab.href === "/dashboard/events" ? pathname === tab.href : pathname.startsWith(tab.href);
        return (
          <Link key={tab.href} href={tab.href} aria-current={active ? "page" : undefined} className={active ? "is-active" : ""}>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
