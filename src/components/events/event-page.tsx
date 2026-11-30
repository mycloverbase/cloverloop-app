import Image from "next/image";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { CalendarDays, Clock, Globe2, MapPin, MonitorPlay, Users } from "lucide-react";
import { PublicStorefrontHeader, StorefrontFooter, type StorefrontView } from "@/components/storefront/public-storefront";
import "./events-public.css";

/** Detail page frame for an event or one-to-one service, in the storefront's theme. */
export function EventPageLayout({
  storefront,
  kindLabel,
  title,
  coverImageUrl,
  facts,
  description,
  aside,
}: {
  storefront: Omit<StorefrontView, "products">;
  kindLabel: string;
  title: string;
  coverImageUrl: string | null;
  facts: { icon: "date" | "time" | "zone" | "place" | "online" | "seats"; text: string }[];
  description: string;
  aside: ReactNode;
}) {
  const style = {
    "--store-primary": storefront.customization.primaryColor,
    "--store-accent": storefront.customization.accentColor,
    "--store-background": storefront.customization.backgroundColor,
  } as CSSProperties;
  const icons = { date: CalendarDays, time: Clock, zone: Globe2, place: MapPin, online: MonitorPlay, seats: Users };
  const storeUrl = `/${encodeURIComponent(storefront.username)}`;
  return (
    <main className={`storefront-shell storefront-theme-${storefront.theme} storefront-banner-${storefront.customization.bannerStyle}`} style={style}>
      <div className="storefront-content">
        <PublicStorefrontHeader store={storefront} compact />
        <section className="product-detail-page">
          <Link className="product-detail-back" href={`${storeUrl}#events`}>← Back to {storefront.store_name}</Link>
          <div className="product-detail-grid">
            <div className="product-detail-main">
              {coverImageUrl ? (
                <div className="product-detail-cover">
                  <Image src={coverImageUrl} alt="" fill priority sizes="(max-width: 760px) 100vw, 58vw" />
                </div>
              ) : null}
              <div className="product-detail-title-row">
                <div>
                  <span className="storefront-product-category">{kindLabel}</span>
                  <h1>{title}</h1>
                </div>
              </div>
              <ul className="event-facts">
                {facts.map((fact) => {
                  const Icon = icons[fact.icon];
                  return <li key={`${fact.icon}-${fact.text}`}><Icon size={17} aria-hidden="true" /> {fact.text}</li>;
                })}
              </ul>
              {description ? (
                <section className="product-detail-description" aria-labelledby="event-about-title">
                  <h2 id="event-about-title">About</h2>
                  <p>{description}</p>
                </section>
              ) : null}
            </div>
            <aside className="product-detail-purchase event-booking-card" aria-label="Book">
              {aside}
            </aside>
          </div>
        </section>
        <StorefrontFooter showSignupLink={false} />
      </div>
    </main>
  );
}
