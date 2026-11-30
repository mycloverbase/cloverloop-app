import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BookingCheckout } from "@/components/events/booking-checkout";
import { EventPageLayout } from "@/components/events/event-page";
import { getStorefrontCheckoutAvailability } from "@/lib/cart/server";
import { isEventBookingConfigured } from "@/lib/events/server";
import { getPublicService } from "@/lib/events/public";
import { timezoneLabel } from "@/lib/events/time";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";
import { getPublishedStorefront } from "@/lib/storefront/server";
import { createSupabasePublicClient } from "@/lib/supabase/public";

type Params = { slug: string; serviceId: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug, serviceId } = await params;
  const service = uuid.test(serviceId) ? await getPublicService(slug, serviceId) : null;
  if (!service) return { robots: { index: false, follow: false } };
  return { title: `${service.name} | CloverLoop`, description: service.description.slice(0, 155) || service.name };
}

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

export default async function PublicServicePage({ params }: { params: Promise<Params> }) {
  const { slug, serviceId } = await params;
  if (!uuid.test(serviceId)) notFound();
  const supabase = createSupabasePublicClient();
  const [storefront, service] = await Promise.all([
    supabase ? getPublishedStorefront(supabase, slug) : Promise.resolve(null),
    getPublicService(slug, serviceId),
  ]);
  if (!storefront || !service) notFound();
  const checkout = await getStorefrontCheckoutAvailability(storefront.username);
  const bookable = checkout.enabled && isEventBookingConfigured(getRazorpayOAuthMode());
  const notice = service.minNoticeMinutes >= 60 ? `${Math.round(service.minNoticeMinutes / 60)} hours` : `${service.minNoticeMinutes} minutes`;

  return (
    <EventPageLayout
      storefront={storefront}
      kindLabel="One-to-one session"
      title={service.name}
      coverImageUrl={null}
      description={service.description}
      facts={[
        { icon: "time", text: `${service.durationMinutes} minutes` },
        service.format === "online"
          ? { icon: "online", text: "Online. A private meeting link is sent when you book." }
          : { icon: "place", text: "In person. The location is shared when you book." },
        { icon: "zone", text: `Times in ${timezoneLabel(service.timezone)}` },
        { icon: "date", text: `Book at least ${notice} ahead, up to ${service.maxAdvanceDays} days out` },
      ]}
      aside={
        <>
          <span className="storefront-eyebrow">Book a session</span>
          <p className="product-detail-price">{money(service.pricePaise)}</p>
          <BookingCheckout
            kind="service"
            id={service.id}
            pricePaise={service.pricePaise}
            timezone={service.timezone}
            available={bookable}
            unavailableReason="Sessions can't be booked right now. Contact the creator."
            cancellationPolicy={service.cancellationPolicy}
          />
        </>
      }
    />
  );
}
