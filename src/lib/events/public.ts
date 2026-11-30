import "server-only";
import type { StorefrontEventCard, StorefrontServiceCard } from "@/components/events/storefront-events";
import { createSupabasePublicClient } from "@/lib/supabase/public";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" ? value : Number(value) || 0);

function coverUrl(path: unknown): string | null {
  const supabase = createSupabasePublicClient();
  return supabase && typeof path === "string" && path
    ? supabase.storage.from("storefront-assets").getPublicUrl(path).data.publicUrl
    : null;
}

/** Upcoming events and published services for a storefront (empty unless the creator is Pro). */
export async function getStorefrontEventListings(username: string): Promise<{ events: StorefrontEventCard[]; services: StorefrontServiceCard[] }> {
  const supabase = createSupabasePublicClient();
  if (!supabase) return { events: [], services: [] };
  const { data, error } = await supabase.rpc("get_storefront_events", { p_username: username });
  if (error || !isRow(data)) return { events: [], services: [] };
  return {
    events: (Array.isArray(data.events) ? data.events : []).filter(isRow).map((event) => ({
      id: text(event.id),
      eventType: event.event_type === "live_show" ? "live_show" : "workshop",
      title: text(event.title),
      coverImageUrl: coverUrl(event.cover_image_path),
      startsAt: text(event.starts_at),
      durationMinutes: num(event.duration_minutes),
      timezone: text(event.timezone) || "Asia/Kolkata",
      format: event.format === "in_person" ? "in_person" : "online",
      venueName: text(event.venue_name) || null,
      ticketPricePaise: num(event.ticket_price_paise),
      soldOut: event.sold_out === true,
    })),
    services: (Array.isArray(data.services) ? data.services : []).filter(isRow).map((service) => ({
      id: text(service.id),
      name: text(service.name),
      description: text(service.description),
      durationMinutes: num(service.duration_minutes),
      pricePaise: num(service.price_paise),
      format: service.format === "in_person" ? "in_person" : "online",
    })),
  };
}

export type PublicEvent = {
  id: string;
  eventType: "workshop" | "live_show";
  title: string;
  description: string;
  coverImageUrl: string | null;
  startsAt: string;
  durationMinutes: number;
  timezone: string;
  format: "online" | "in_person";
  venueName: string | null;
  venueAddress: string | null;
  ticketPricePaise: number;
  capacity: number;
  seatsLeft: number;
  registrationClosesAt: string;
  registrationOpen: boolean;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
};

export async function getPublicEvent(username: string, eventId: string): Promise<PublicEvent | null> {
  const supabase = createSupabasePublicClient();
  if (!supabase) return null;
  const { data } = await supabase.rpc("get_public_event", { p_username: username, p_event_id: eventId });
  if (!isRow(data)) return null;
  return {
    id: text(data.id),
    eventType: data.event_type === "live_show" ? "live_show" : "workshop",
    title: text(data.title),
    description: text(data.description),
    coverImageUrl: coverUrl(data.cover_image_path),
    startsAt: text(data.starts_at),
    durationMinutes: num(data.duration_minutes),
    timezone: text(data.timezone) || "Asia/Kolkata",
    format: data.format === "in_person" ? "in_person" : "online",
    venueName: text(data.venue_name) || null,
    venueAddress: text(data.venue_address) || null,
    ticketPricePaise: num(data.ticket_price_paise),
    capacity: num(data.capacity),
    seatsLeft: num(data.seats_left),
    registrationClosesAt: text(data.registration_closes_at),
    registrationOpen: data.registration_open === true,
    cancellationPolicy: text(data.cancellation_policy),
    cancellationCutoffHours: num(data.cancellation_cutoff_hours),
  };
}

export type PublicService = {
  id: string;
  name: string;
  description: string;
  durationMinutes: number;
  pricePaise: number;
  format: "online" | "in_person";
  timezone: string;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
};

export async function getPublicService(username: string, serviceId: string): Promise<PublicService | null> {
  const supabase = createSupabasePublicClient();
  if (!supabase) return null;
  const { data } = await supabase.rpc("get_public_service", { p_username: username, p_service_id: serviceId });
  if (!isRow(data)) return null;
  return {
    id: text(data.id),
    name: text(data.name),
    description: text(data.description),
    durationMinutes: num(data.duration_minutes),
    pricePaise: num(data.price_paise),
    format: data.format === "in_person" ? "in_person" : "online",
    timezone: text(data.timezone) || "Asia/Kolkata",
    minNoticeMinutes: num(data.min_notice_minutes),
    maxAdvanceDays: num(data.max_advance_days),
    cancellationPolicy: text(data.cancellation_policy),
    cancellationCutoffHours: num(data.cancellation_cutoff_hours),
  };
}
