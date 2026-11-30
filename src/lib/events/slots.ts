import { addDays, weekdayOf, zonedTimeToUtc } from "@/lib/events/time";

export type AvailabilityRule = { weekday: number; startMinute: number; endMinute: number };
export type BusyInterval = { start: string; end: string };

export type SlotInputs = {
  rules: AvailabilityRule[];
  durationMinutes: number;
  bufferMinutes: number;
  timezone: string;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  busy: BusyInterval[];
};

/**
 * Bookable start times for one calendar date in the service's time zone. Slots start at each
 * availability window's start and then every (duration + buffer) minutes, matching
 * public.service_slot_is_bookable in the database.
 */
export function slotsForDate(inputs: SlotInputs, date: string, now = new Date()): string[] {
  const step = inputs.durationMinutes + inputs.bufferMinutes;
  const earliest = now.getTime() + inputs.minNoticeMinutes * 60_000;
  const latest = now.getTime() + inputs.maxAdvanceDays * 86_400_000;
  const busy = inputs.busy
    .map((interval) => ({ start: Date.parse(interval.start), end: Date.parse(interval.end) }))
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.end > interval.start);
  const weekday = weekdayOf(date);
  const slots = new Set<string>();

  for (const rule of inputs.rules.filter((candidate) => candidate.weekday === weekday)) {
    for (let minute = rule.startMinute; minute + inputs.durationMinutes <= rule.endMinute; minute += step) {
      const start = zonedTimeToUtc(date, minute, inputs.timezone).getTime();
      const blockedEnd = start + step * 60_000;
      if (start < earliest || start > latest) continue;
      if (busy.some((interval) => interval.start < blockedEnd && start < interval.end)) continue;
      slots.add(new Date(start).toISOString());
    }
  }
  return [...slots].sort();
}

/** Calendar dates (in the service's time zone) a customer can pick from, today onwards. */
export function bookableDates(inputs: Pick<SlotInputs, "rules" | "maxAdvanceDays">, today: string): string[] {
  const weekdays = new Set(inputs.rules.map((rule) => rule.weekday));
  const dates: string[] = [];
  for (let offset = 0; offset <= Math.min(inputs.maxAdvanceDays, 365); offset += 1) {
    const date = addDays(today, offset);
    if (weekdays.has(weekdayOf(date))) dates.push(date);
  }
  return dates;
}

/** True when a requested start time is one of the slots for its date. */
export function isOfferedSlot(inputs: SlotInputs, startsAt: string, date: string, now = new Date()): boolean {
  const requested = new Date(startsAt).toISOString();
  return slotsForDate(inputs, date, now).includes(requested);
}
