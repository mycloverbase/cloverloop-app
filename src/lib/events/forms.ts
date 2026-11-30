import { isValidTimezone, localInputToIso } from "@/lib/events/time";
import type { AvailabilityRule } from "@/lib/events/slots";

export type EventType = "workshop" | "live_show";
export type EventFormat = "online" | "in_person";

export type EventFormInput = {
  id?: string;
  eventType: EventType;
  title: string;
  description: string;
  coverImagePath: string | null;
  startsAtLocal: string;
  durationMinutes: number;
  timezone: string;
  format: EventFormat;
  venueName: string;
  venueAddress: string;
  onlineLocation: string;
  priceRupees: string;
  capacity: number;
  closesAtLocal: string;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
  publish: boolean;
};

export type ServiceFormInput = {
  id?: string;
  name: string;
  description: string;
  durationMinutes: number;
  priceRupees: string;
  format: EventFormat;
  location: string;
  onlineLocation: string;
  timezone: string;
  bufferMinutes: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
  cancellationPolicy: string;
  cancellationCutoffHours: number;
  availability: AvailabilityRule[];
  publish: boolean;
};

export type FormResult<T> = { ok: true; value: T } | { ok: false; field: string; message: string };

const fail = <T>(field: string, message: string): FormResult<T> => ({ ok: false, field, message });

export function parsePriceRupees(value: string): number | null {
  const cleaned = value.trim().replace(/,/g, "");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(cleaned)) return null;
  const [rupees, fraction = ""] = cleaned.split(".");
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
  return paise >= 100 && paise <= 10_000_000 ? paise : null;
}

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === "https:" && value.length <= 500;
  } catch {
    return false;
  }
};

/** Validates the event form and returns the save_my_event payload. */
export function buildEventPayload(input: EventFormInput, now = new Date()): FormResult<Record<string, unknown>> {
  const title = input.title.trim();
  if (title.length < 3 || title.length > 120) return fail("title", "Give the event a title of 3 to 120 characters.");
  if (input.description.length > 5000) return fail("description", "Keep the description under 5,000 characters.");
  if (!isValidTimezone(input.timezone)) return fail("timezone", "Choose a valid time zone.");
  const startsAt = localInputToIso(input.startsAtLocal, input.timezone);
  if (!startsAt) return fail("startsAt", "Choose the date and start time.");
  if (input.publish && Date.parse(startsAt) <= now.getTime()) return fail("startsAt", "The event must start in the future.");
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 15 || input.durationMinutes > 1440) {
    return fail("duration", "Duration must be between 15 minutes and 24 hours.");
  }
  const format: EventFormat = input.eventType === "workshop" ? "online" : input.format;
  const venueName = input.venueName.trim();
  const venueAddress = input.venueAddress.trim();
  const onlineLocation = input.onlineLocation.trim();
  if (format === "in_person" && input.publish && (!venueName || !venueAddress)) {
    return fail("venue", "Add the venue name and address before publishing.");
  }
  if (format === "online" && onlineLocation && !isHttpsUrl(onlineLocation)) {
    return fail("onlineLocation", "Use a full https:// meeting or streaming link.");
  }
  if (format === "online" && input.publish && !onlineLocation) {
    return fail("onlineLocation", "Add the meeting or streaming link before publishing. Only confirmed attendees will see it.");
  }
  const price = parsePriceRupees(input.priceRupees);
  if (!price) return fail("price", "Ticket price must be between ₹1 and ₹1,00,000.");
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 10000) {
    return fail("capacity", "Capacity must be between 1 and 10,000.");
  }
  const closesAt = input.closesAtLocal ? localInputToIso(input.closesAtLocal, input.timezone) : startsAt;
  if (!closesAt || Date.parse(closesAt) > Date.parse(startsAt)) {
    return fail("closesAt", "Registration must close at or before the start time.");
  }
  if (input.cancellationPolicy.length > 1000) return fail("cancellationPolicy", "Keep the policy under 1,000 characters.");
  if (!Number.isInteger(input.cancellationCutoffHours) || input.cancellationCutoffHours < 0 || input.cancellationCutoffHours > 720) {
    return fail("cancellationCutoff", "The cancellation cut-off must be between 0 and 720 hours.");
  }
  return {
    ok: true,
    value: {
      ...(input.id ? { id: input.id } : {}),
      event_type: input.eventType,
      title,
      description: input.description.trim(),
      cover_image_path: input.coverImagePath,
      starts_at: startsAt,
      duration_minutes: input.durationMinutes,
      timezone: input.timezone,
      format,
      venue_name: format === "in_person" ? venueName : "",
      venue_address: format === "in_person" ? venueAddress : "",
      online_location: format === "online" ? onlineLocation : "",
      ticket_price_paise: price,
      capacity: input.capacity,
      registration_closes_at: closesAt,
      cancellation_policy: input.cancellationPolicy.trim(),
      cancellation_cutoff_hours: input.cancellationCutoffHours,
      status: input.publish ? "published" : "draft",
    },
  };
}

/** Merges overlapping windows and validates the weekly availability. */
export function normaliseAvailability(rules: AvailabilityRule[]): AvailabilityRule[] | null {
  const valid = rules.filter((rule) =>
    Number.isInteger(rule.weekday) && rule.weekday >= 0 && rule.weekday <= 6 &&
    Number.isInteger(rule.startMinute) && Number.isInteger(rule.endMinute) &&
    rule.startMinute >= 0 && rule.endMinute <= 1440 && rule.endMinute > rule.startMinute);
  if (valid.length !== rules.length) return null;
  const merged: AvailabilityRule[] = [];
  for (const rule of [...valid].sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute)) {
    const last = merged[merged.length - 1];
    if (last && last.weekday === rule.weekday && rule.startMinute <= last.endMinute) {
      last.endMinute = Math.max(last.endMinute, rule.endMinute);
    } else {
      merged.push({ ...rule });
    }
  }
  return merged.length <= 28 ? merged : null;
}

export function buildServicePayload(input: ServiceFormInput): FormResult<{ service: Record<string, unknown>; availability: Record<string, number>[] }> {
  const name = input.name.trim();
  if (name.length < 3 || name.length > 120) return fail("name", "Give the service a name of 3 to 120 characters.");
  if (input.description.length > 5000) return fail("description", "Keep the description under 5,000 characters.");
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 15 || input.durationMinutes > 480) {
    return fail("duration", "Sessions must be between 15 minutes and 8 hours.");
  }
  const price = parsePriceRupees(input.priceRupees);
  if (!price) return fail("price", "Price must be between ₹1 and ₹1,00,000.");
  if (!isValidTimezone(input.timezone)) return fail("timezone", "Choose a valid time zone.");
  const location = input.location.trim();
  const onlineLocation = input.onlineLocation.trim();
  if (input.format === "in_person" && input.publish && !location) {
    return fail("location", "Add where sessions take place. Only confirmed customers will see it.");
  }
  if (input.format === "online" && onlineLocation && !isHttpsUrl(onlineLocation)) {
    return fail("onlineLocation", "Use a full https:// meeting link, or leave it empty to use Google Meet.");
  }
  const bounds: [string, number, number, number, string][] = [
    ["buffer", input.bufferMinutes, 0, 240, "Buffer time must be between 0 and 240 minutes."],
    ["minNotice", input.minNoticeHours, 0, 720, "Minimum notice must be between 0 and 720 hours."],
    ["maxAdvance", input.maxAdvanceDays, 1, 365, "The booking window must be between 1 and 365 days."],
    ["cancellationCutoff", input.cancellationCutoffHours, 0, 720, "The cancellation cut-off must be between 0 and 720 hours."],
  ];
  for (const [field, value, min, max, message] of bounds) {
    if (!Number.isInteger(value) || value < min || value > max) return fail(field, message);
  }
  if (input.cancellationPolicy.length > 1000) return fail("cancellationPolicy", "Keep the policy under 1,000 characters.");
  const availability = normaliseAvailability(input.availability);
  if (!availability) return fail("availability", "Check your available times: each window must end after it starts.");
  if (input.publish && !availability.length) return fail("availability", "Add at least one available time before publishing.");
  if (availability.some((rule) => rule.endMinute - rule.startMinute < input.durationMinutes)) {
    return fail("availability", "Each available window must be at least as long as one session.");
  }
  return {
    ok: true,
    value: {
      service: {
        ...(input.id ? { id: input.id } : {}),
        name,
        description: input.description.trim(),
        duration_minutes: input.durationMinutes,
        price_paise: price,
        format: input.format,
        location: input.format === "in_person" ? location : "",
        online_location: input.format === "online" ? onlineLocation : "",
        timezone: input.timezone,
        buffer_minutes: input.bufferMinutes,
        min_notice_minutes: input.minNoticeHours * 60,
        max_advance_days: input.maxAdvanceDays,
        cancellation_policy: input.cancellationPolicy.trim(),
        cancellation_cutoff_hours: input.cancellationCutoffHours,
        status: input.publish ? "published" : "draft",
      },
      availability: availability.map((rule) => ({ weekday: rule.weekday, start_minute: rule.startMinute, end_minute: rule.endMinute })),
    },
  };
}
