import Image from "next/image";
import Link from "next/link";
import { CalendarDays, MapPin, MonitorPlay, UserRound } from "lucide-react";
import { formatInZone } from "@/lib/events/time";
import "./events-public.css";

export type StorefrontEventCard = {
  id: string;
  eventType: "workshop" | "live_show";
  title: string;
  coverImageUrl: string | null;
  startsAt: string;
  durationMinutes: number;
  timezone: string;
  format: "online" | "in_person";
  venueName: string | null;
  ticketPricePaise: number;
  soldOut: boolean;
};

export type StorefrontServiceCard = {
  id: string;
  name: string;
  description: string;
  durationMinutes: number;
  pricePaise: number;
  format: "online" | "in_person";
};

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100);

/** Events and one-to-one sessions on a Pro Creator's storefront. */
export function StorefrontEvents({
  username,
  events,
  services,
}: {
  username: string;
  events: StorefrontEventCard[];
  services: StorefrontServiceCard[];
}) {
  if (!events.length && !services.length) return null;
  const base = `/${encodeURIComponent(username)}`;
  return (
    <section className="storefront-section storefront-events" id="events" aria-labelledby="storefront-events-title">
      <div className="storefront-section-heading">
        <div><h2 id="storefront-events-title">Events &amp; sessions</h2></div>
      </div>
      <div className="storefront-events-grid">
        {events.map((event) => (
          <Link key={event.id} href={`${base}/events/${event.id}`} className="storefront-event-card">
            {event.coverImageUrl ? (
              <Image src={event.coverImageUrl} alt="" width={960} height={720} unoptimized loading="lazy" />
            ) : (
              <span className="storefront-event-date" aria-hidden="true">
                <strong>{formatInZone(event.startsAt, event.timezone, { day: "numeric", dateStyle: undefined, timeStyle: undefined })}</strong>
                {formatInZone(event.startsAt, event.timezone, { month: "short", dateStyle: undefined, timeStyle: undefined })}
              </span>
            )}
            <div className="storefront-event-copy">
              <span className="storefront-event-kind">{event.eventType === "workshop" ? "Online workshop" : "Live show"}</span>
              <h3>{event.title}</h3>
              <p><CalendarDays size={14} aria-hidden="true" /> {formatInZone(event.startsAt, event.timezone)}</p>
              <p>
                {event.format === "online"
                  ? <><MonitorPlay size={14} aria-hidden="true" /> Online</>
                  : <><MapPin size={14} aria-hidden="true" /> {event.venueName ?? "In person"}</>}
              </p>
              <div className="storefront-event-price">
                <strong>{money(event.ticketPricePaise)}</strong>
                <span className={event.soldOut ? "is-sold-out" : ""}>{event.soldOut ? "Sold out" : "Get tickets"}</span>
              </div>
            </div>
          </Link>
        ))}
        {services.map((service) => (
          <Link key={service.id} href={`${base}/sessions/${service.id}`} className="storefront-event-card is-service">
            <span className="storefront-event-date is-service" aria-hidden="true"><UserRound size={22} /></span>
            <div className="storefront-event-copy">
              <span className="storefront-event-kind">One-to-one · {service.durationMinutes} min</span>
              <h3>{service.name}</h3>
              {service.description ? <p className="storefront-event-description">{service.description}</p> : null}
              <p>{service.format === "online" ? <><MonitorPlay size={14} aria-hidden="true" /> Online</> : <><MapPin size={14} aria-hidden="true" /> In person</>}</p>
              <div className="storefront-event-price">
                <strong>{money(service.pricePaise)}</strong>
                <span>Book a time</span>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
