/** Time-zone helpers without external libraries (Intl only). */

export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Australia/Sydney",
  "UTC",
] as const;

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function zonedParts(instant: Date, timezone: string): Parts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** Offset of the zone from UTC at an instant, in minutes (e.g. +330 for India). */
export function timezoneOffsetMinutes(instant: Date, timezone: string): number {
  const p = zonedParts(instant, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** The instant at which the wall-clock time `date` + `minuteOfDay` occurs in `timezone`. */
export function zonedTimeToUtc(date: string, minuteOfDay: number, timezone: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const wallClock = Date.UTC(year, month - 1, day, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  let guess = wallClock - timezoneOffsetMinutes(new Date(wallClock), timezone) * 60000;
  // Re-check once: the offset can differ either side of a daylight-saving change.
  guess = wallClock - timezoneOffsetMinutes(new Date(guess), timezone) * 60000;
  return new Date(guess);
}

/** Converts an HTML datetime-local value (YYYY-MM-DDTHH:mm) in `timezone` to an ISO instant. */
export function localInputToIso(value: string, timezone: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match || !isValidTimezone(timezone)) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  if (minutes >= 1440) return null;
  const instant = zonedTimeToUtc(match[1], minutes, timezone);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
}

/** ISO instant → datetime-local value in `timezone`, for editing forms. */
export function isoToLocalInput(iso: string, timezone: string): string {
  const p = zonedParts(new Date(iso), timezone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function localDateInZone(instant: Date, timezone: string): string {
  const p = zonedParts(instant, timezone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Weekday (0 = Sunday) of a calendar date, independent of time zone. */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function formatInZone(iso: string, timezone: string, options: Intl.DateTimeFormatOptions = {}) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
    ...options,
  }).format(new Date(iso));
}

export function timezoneLabel(timezone: string, at = new Date()): string {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
  return name ? `${timezone.replace(/_/g, " ")} (${name})` : timezone;
}

export function minutesToLabel(minuteOfDay: number): string {
  const hours = Math.floor(minuteOfDay / 60);
  const minutes = minuteOfDay % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
