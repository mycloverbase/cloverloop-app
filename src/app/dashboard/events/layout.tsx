import type { ReactNode } from "react";
import { EventsSubnav } from "@/components/events/events-subnav";
import "@/components/events/events.css";
import "@/components/orders/orders.css";

export default function EventsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-page-content events-section">
      <header className="dashboard-page-heading events-heading">
        <div>
          <span className="eyebrow">Pro Creator</span>
          <h1>Events</h1>
          <p>Online workshops, live shows and one-to-one sessions, paid straight to your Razorpay account.</p>
        </div>
      </header>
      <EventsSubnav />
      {children}
    </div>
  );
}
