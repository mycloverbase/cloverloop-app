import type { AvailabilityRule } from "@/lib/events/slots";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0;
};
const rows = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is Row => typeof item === "object" && item !== null) : []);

export type CreatorEvent = {
  id: string;
  eventType: "workshop" | "live_show";
  title: string;
  description: string;
  coverImagePath: string | null;
  startsAt: string;
  durationMinutes: number;
  timezone: string;
  format: "online" | "in_person";
  venueName: string;
  venueAddress: string;
  onlineLocation: string;
  ticketPricePaise: number;
  capacity: number;
  registrationClosesAt: string;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
  status: "draft" | "published" | "cancelled";
  confirmedCount: number;
  revenuePaise: number;
};

export type CreatorService = {
  id: string;
  name: string;
  description: string;
  durationMinutes: number;
  pricePaise: number;
  format: "online" | "in_person";
  location: string;
  onlineLocation: string;
  timezone: string;
  bufferMinutes: number;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
  status: "draft" | "published" | "archived";
  availability: AvailabilityRule[];
  confirmedCount: number;
};

export type EventAnalytics = {
  totalBookings: number;
  successfulBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  upcomingBookings: number;
  upcomingEvents: number;
  grossRevenuePaise: number;
  refundsDuePaise: number;
  refundedPaise: number;
  commissionPaise: number;
};

export type EventsWorkspace = { isPro: boolean; events: CreatorEvent[]; services: CreatorService[]; analytics: EventAnalytics };

export function parseEventsWorkspace(data: unknown): EventsWorkspace {
  const row = (data && typeof data === "object" ? data : {}) as Row;
  const analytics = (row.analytics && typeof row.analytics === "object" ? row.analytics : {}) as Row;
  return {
    isPro: row.is_pro === true,
    events: rows(row.events).map((event) => ({
      id: text(event.id),
      eventType: event.event_type === "live_show" ? "live_show" : "workshop",
      title: text(event.title),
      description: text(event.description),
      coverImagePath: text(event.cover_image_path) || null,
      startsAt: text(event.starts_at),
      durationMinutes: num(event.duration_minutes),
      timezone: text(event.timezone),
      format: event.format === "in_person" ? "in_person" : "online",
      venueName: text(event.venue_name),
      venueAddress: text(event.venue_address),
      onlineLocation: text(event.online_location),
      ticketPricePaise: num(event.ticket_price_paise),
      capacity: num(event.capacity),
      registrationClosesAt: text(event.registration_closes_at),
      cancellationPolicy: text(event.cancellation_policy),
      cancellationCutoffHours: num(event.cancellation_cutoff_hours),
      status: event.status === "published" || event.status === "cancelled" ? event.status : "draft",
      confirmedCount: num(event.confirmed_count),
      revenuePaise: num(event.revenue_paise),
    })),
    services: rows(row.services).map((service) => ({
      id: text(service.id),
      name: text(service.name),
      description: text(service.description),
      durationMinutes: num(service.duration_minutes),
      pricePaise: num(service.price_paise),
      format: service.format === "in_person" ? "in_person" : "online",
      location: text(service.location),
      onlineLocation: text(service.online_location),
      timezone: text(service.timezone),
      bufferMinutes: num(service.buffer_minutes),
      minNoticeMinutes: num(service.min_notice_minutes),
      maxAdvanceDays: num(service.max_advance_days),
      cancellationPolicy: text(service.cancellation_policy),
      cancellationCutoffHours: num(service.cancellation_cutoff_hours),
      status: service.status === "published" || service.status === "archived" ? service.status : "draft",
      availability: rows(service.availability).map((rule) => ({
        weekday: num(rule.weekday),
        startMinute: num(rule.start_minute),
        endMinute: num(rule.end_minute),
      })),
      confirmedCount: num(service.confirmed_count),
    })),
    analytics: {
      totalBookings: num(analytics.total_bookings),
      successfulBookings: num(analytics.successful_bookings),
      completedBookings: num(analytics.completed_bookings),
      cancelledBookings: num(analytics.cancelled_bookings),
      upcomingBookings: num(analytics.upcoming_bookings),
      upcomingEvents: num(analytics.upcoming_events),
      grossRevenuePaise: num(analytics.gross_revenue_paise),
      refundsDuePaise: num(analytics.refunds_due_paise),
      refundedPaise: num(analytics.refunded_paise),
      commissionPaise: num(analytics.commission_paise),
    },
  };
}

export type BookingListItem = {
  id: string;
  reference: string;
  bookingType: "event" | "service";
  title: string;
  format: "online" | "in_person";
  customerName: string;
  customerEmail: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  status: string;
  refundStatus: string;
  amountPaise: number;
  meetingStatus: string;
};

export function parseBookingList(data: unknown): { total: number; bookings: BookingListItem[] } {
  const row = (data && typeof data === "object" ? data : {}) as Row;
  return {
    total: num(row.total),
    bookings: rows(row.bookings).map((booking) => ({
      id: text(booking.id),
      reference: text(booking.booking_reference),
      bookingType: booking.booking_type === "service" ? "service" : "event",
      title: text(booking.title),
      format: booking.format === "in_person" ? "in_person" : "online",
      customerName: text(booking.customer_name),
      customerEmail: text(booking.customer_email),
      startsAt: text(booking.starts_at),
      endsAt: text(booking.ends_at),
      timezone: text(booking.timezone) || "Asia/Kolkata",
      status: text(booking.booking_status),
      refundStatus: text(booking.refund_status),
      amountPaise: num(booking.amount_paise),
      meetingStatus: text(booking.meeting_setup_status),
    })),
  };
}

export const BOOKING_STATUS_LABELS: Record<string, string> = {
  pending_payment: "Pending payment",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  completed: "Completed",
  refunded: "Refunded",
  expired: "Expired",
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
