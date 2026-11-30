import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BookingCheckout } from "@/components/events/booking-checkout";
import { EventPageLayout } from "@/components/events/event-page";
import { getStorefrontCheckoutAvailability } from "@/lib/cart/server";
import { isEventBookingConfigured } from "@/lib/events/server";
import { getPublicEvent } from "@/lib/events/public";
import { formatInZone, timezoneLabel } from "@/lib/events/time";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { getPublishedStorefront } from "@/lib/storefront/server";
import { createSupabasePublicClient } from "@/lib/supabase/public";

type Params = { slug: string; eventId: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug, eventId } = await params;
  const event = uuid.test(eventId) ? await getPublicEvent(slug, eventId) : null;
  if (!event) return { robots: { index: false, follow: false } };
  return { title: `${event.title} | CloverLoop`, description: event.description.slice(0, 155) || event.title };
}

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

export default async function PublicEventPage({ params }: { params: Promise<Params> }) {
  const { slug, eventId } = await params;
  if (!uuid.test(eventId)) notFound();
  const supabase = createSupabasePublicClient();
  const [storefront, event] = await Promise.all([
    supabase ? getPublishedStorefront(supabase, slug) : Promise.resolve(null),
    getPublicEvent(slug, eventId),
  ]);
  if (!storefront || !event) notFound();
  const checkout = await getStorefrontCheckoutAvailability(storefront.username);
  const bookable = checkout.enabled && isEventBookingConfigured(getRazorpayOAuthMode());
  const end = new Date(Date.parse(event.startsAt) + event.durationMinutes * 60_000).toISOString();
  const unavailable = !event.registrationOpen
    ? "Registration for this event has closed."
    : event.seatsLeft <= 0
      ? "This event is sold out."
      : !bookable
        ? "Tickets aren't on sale right now. Contact the creator."
        : undefined;

  return (
    <EventPageLayout
      storefront={storefront}
      kindLabel={event.eventType === "workshop" ? "Online workshop" : "Live show"}
      title={event.title}
      coverImageUrl={event.coverImageUrl}
      description={event.description}
      facts={[
        { icon: "date", text: formatInZone(event.startsAt, event.timezone, { dateStyle: "full", timeStyle: undefined }) },
        { icon: "time", text: `${formatInZone(event.startsAt, event.timezone, { dateStyle: undefined, timeStyle: "short" })} – ${formatInZone(end, event.timezone, { dateStyle: undefined, timeStyle: "short" })} (${event.durationMinutes} min)` },
        { icon: "zone", text: timezoneLabel(event.timezone, new Date(event.startsAt)) },
        event.format === "online"
          ? { icon: "online", text: "Online. The joining link is sent to confirmed attendees." }
          : { icon: "place", text: [event.venueName, event.venueAddress].filter(Boolean).join(", ") },
        { icon: "seats", text: event.seatsLeft > 0 ? `${event.seatsLeft} of ${event.capacity} seats left` : "Sold out" },
      ]}
      aside={
        <>
          <span className="storefront-eyebrow">Tickets</span>
          <p className="product-detail-price">{money(event.ticketPricePaise)}</p>
          <p className="event-closes">Registration closes {formatInZone(event.registrationClosesAt, event.timezone)}</p>
          <BookingCheckout
            kind="event"
            id={event.id}
            pricePaise={event.ticketPricePaise}
            timezone={event.timezone}
            available={!unavailable}
            unavailableReason={unavailable}
            cancellationPolicy={event.cancellationPolicy}
          />
        </>
      }
    />
  );
}
