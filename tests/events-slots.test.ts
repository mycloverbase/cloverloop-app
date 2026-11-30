import { describe, expect, it } from "vitest";
import { bookableDates, isOfferedSlot, slotsForDate, type SlotInputs } from "@/lib/events/slots";
import { isoToLocalInput, localInputToIso, timezoneOffsetMinutes, weekdayOf, zonedTimeToUtc } from "@/lib/events/time";
import { buildEventPayload, buildServicePayload, normaliseAvailability, parsePriceRupees } from "@/lib/events/forms";

describe("time zones", () => {
  it("converts wall-clock times in India to UTC", () => {
    expect(zonedTimeToUtc("2026-12-10", 600, "Asia/Kolkata").toISOString()).toBe("2026-12-10T04:30:00.000Z");
    expect(localInputToIso("2026-12-10T10:00", "Asia/Kolkata")).toBe("2026-12-10T04:30:00.000Z");
    expect(isoToLocalInput("2026-12-10T04:30:00.000Z", "Asia/Kolkata")).toBe("2026-12-10T10:00");
    expect(timezoneOffsetMinutes(new Date("2026-12-10T00:00:00Z"), "Asia/Kolkata")).toBe(330);
  });

  it("handles daylight-saving changes", () => {
    // New York: EDT (-4) in July, EST (-5) in December.
    expect(zonedTimeToUtc("2026-07-01", 540, "America/New_York").toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedTimeToUtc("2026-12-01", 540, "America/New_York").toISOString()).toBe("2026-12-01T14:00:00.000Z");
    // The day clocks go back (2026-11-01): 09:00 is after the change.
    expect(zonedTimeToUtc("2026-11-01", 540, "America/New_York").toISOString()).toBe("2026-11-01T14:00:00.000Z");
  });

  it("rejects malformed inputs", () => {
    expect(localInputToIso("2026-12-10 10:00", "Asia/Kolkata")).toBeNull();
    expect(localInputToIso("2026-12-10T10:00", "Mars/Olympus")).toBeNull();
    expect(weekdayOf("2026-12-10")).toBe(4);
  });
});

describe("one-to-one slots", () => {
  const base: SlotInputs = {
    rules: [{ weekday: 4, startMinute: 600, endMinute: 780 }], // Thursday 10:00–13:00
    durationMinutes: 45,
    bufferMinutes: 15,
    timezone: "Asia/Kolkata",
    minNoticeMinutes: 60,
    maxAdvanceDays: 60,
    busy: [],
  };
  const now = new Date("2026-12-01T00:00:00Z");

  it("steps by duration plus buffer within each window", () => {
    expect(slotsForDate(base, "2026-12-10", now)).toEqual([
      "2026-12-10T04:30:00.000Z", // 10:00
      "2026-12-10T05:30:00.000Z", // 11:00
      "2026-12-10T06:30:00.000Z", // 12:00 (ends 12:45, fits before 13:00)
    ]);
    expect(slotsForDate(base, "2026-12-11", now)).toEqual([]); // Friday: no availability
  });

  it("removes slots that overlap busy time, including the buffer", () => {
    const busy = [{ start: "2026-12-10T05:50:00.000Z", end: "2026-12-10T06:10:00.000Z" }]; // 11:20–11:40
    expect(slotsForDate({ ...base, busy }, "2026-12-10", now)).toEqual(["2026-12-10T04:30:00.000Z", "2026-12-10T06:30:00.000Z"]);
    // A busy period that starts exactly when a slot's buffer ends doesn't block it.
    const touching = [{ start: "2026-12-10T05:30:00.000Z", end: "2026-12-10T05:40:00.000Z" }];
    expect(slotsForDate({ ...base, busy: touching }, "2026-12-10", now)).toContain("2026-12-10T04:30:00.000Z");
  });

  it("applies minimum notice and the booking window", () => {
    const soon = new Date("2026-12-10T04:00:00Z"); // 09:30, notice 60 min
    expect(slotsForDate(base, "2026-12-10", soon)).toEqual(["2026-12-10T05:30:00.000Z", "2026-12-10T06:30:00.000Z"]);
    expect(slotsForDate({ ...base, maxAdvanceDays: 5 }, "2026-12-10", now)).toEqual([]);
    expect(bookableDates({ rules: base.rules, maxAdvanceDays: 14 }, "2026-12-01")).toEqual(["2026-12-03", "2026-12-10"]);
  });

  it("only accepts offered start times", () => {
    expect(isOfferedSlot(base, "2026-12-10T05:30:00.000Z", "2026-12-10", now)).toBe(true);
    expect(isOfferedSlot(base, "2026-12-10T05:40:00.000Z", "2026-12-10", now)).toBe(false);
  });
});

describe("event and service forms", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const event = {
    eventType: "workshop" as const,
    title: "Watercolour basics",
    description: "",
    coverImagePath: null,
    startsAtLocal: "2026-12-20T18:00",
    durationMinutes: 90,
    timezone: "Asia/Kolkata",
    format: "in_person" as const,
    venueName: "",
    venueAddress: "",
    onlineLocation: "https://zoom.us/j/1",
    priceRupees: "499",
    capacity: 30,
    closesAtLocal: "",
    cancellationPolicy: "",
    cancellationCutoffHours: 24,
    publish: true,
  };

  it("builds a workshop payload (always online) priced in paise", () => {
    const result = buildEventPayload(event, now);
    expect(result).toMatchObject({ ok: true, value: { format: "online", ticket_price_paise: 49900, starts_at: "2026-12-20T12:30:00.000Z", registration_closes_at: "2026-12-20T12:30:00.000Z" } });
  });

  it("requires a private link for online events and a venue for in-person shows", () => {
    expect(buildEventPayload({ ...event, onlineLocation: "" }, now)).toMatchObject({ ok: false, field: "onlineLocation" });
    expect(buildEventPayload({ ...event, onlineLocation: "http://insecure" }, now)).toMatchObject({ ok: false, field: "onlineLocation" });
    expect(buildEventPayload({ ...event, eventType: "live_show", format: "in_person" }, now)).toMatchObject({ ok: false, field: "venue" });
    expect(buildEventPayload({ ...event, startsAtLocal: "2026-11-01T10:00" }, now)).toMatchObject({ ok: false, field: "startsAt" });
    expect(buildEventPayload({ ...event, closesAtLocal: "2026-12-21T10:00" }, now)).toMatchObject({ ok: false, field: "closesAt" });
  });

  it("validates prices", () => {
    expect(parsePriceRupees("1,499.50")).toBe(149950);
    expect(parsePriceRupees("0.50")).toBeNull();
    expect(parsePriceRupees("100001")).toBeNull();
    expect(parsePriceRupees("12.345")).toBeNull();
  });

  it("merges availability and checks session length", () => {
    expect(normaliseAvailability([
      { weekday: 1, startMinute: 600, endMinute: 720 },
      { weekday: 1, startMinute: 700, endMinute: 800 },
      { weekday: 2, startMinute: 600, endMinute: 660 },
    ])).toEqual([{ weekday: 1, startMinute: 600, endMinute: 800 }, { weekday: 2, startMinute: 600, endMinute: 660 }]);
    expect(normaliseAvailability([{ weekday: 1, startMinute: 700, endMinute: 600 }])).toBeNull();
    const service = {
      name: "Guitar lesson", description: "", durationMinutes: 60, priceRupees: "800", format: "online" as const,
      location: "", onlineLocation: "", timezone: "Asia/Kolkata", bufferMinutes: 10, minNoticeHours: 12,
      maxAdvanceDays: 30, cancellationPolicy: "", cancellationCutoffHours: 24,
      availability: [{ weekday: 1, startMinute: 600, endMinute: 630 }], publish: true,
    };
    expect(buildServicePayload(service)).toMatchObject({ ok: false, field: "availability" });
    expect(buildServicePayload({ ...service, availability: [{ weekday: 1, startMinute: 600, endMinute: 900 }] })).toMatchObject({
      ok: true,
      value: { service: { min_notice_minutes: 720, price_paise: 80000 }, availability: [{ weekday: 1, start_minute: 600, end_minute: 900 }] },
    });
  });
});
