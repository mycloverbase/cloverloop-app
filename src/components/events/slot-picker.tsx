"use client";

import { ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, localDateInZone, timezoneLabel } from "@/lib/events/time";
import { AsyncActionButton } from "@/components/pending-action-button";

function dateParts(date: string) {
  const instant = new Date(`${date}T12:00:00Z`);
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...options, timeZone: "UTC" }).format(instant);
  return { weekday: format({ weekday: "short" }), day: format({ day: "numeric" }), full: format({ weekday: "long", day: "numeric", month: "long" }) };
}

function monthLabel(dates: string[]) {
  const months = [...new Set(dates.map((date) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))))];
  return months.join(" – ");
}

function timeLabel(iso: string, timezone: string) {
  return new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: timezone }).format(new Date(iso));
}

/** Date strip + time slots for a one-to-one service, in the service's time zone. */
export function SlotPicker({
  serviceId,
  timezone,
  onPick,
  busy = false,
  actionLabel,
  selected,
}: {
  serviceId: string;
  timezone: string;
  onPick: (startsAt: string) => void;
  busy?: boolean;
  actionLabel?: string;
  selected?: string | null;
}) {
  const today = useMemo(() => localDateInZone(new Date(), timezone), [timezone]);
  const [weekStart, setWeekStart] = useState(today);
  const [date, setDate] = useState(today);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState<string | null>(selected ?? null);
  const days = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

  const load = useCallback(async (value: string) => {
    setSlots(null);
    setError("");
    try {
      const response = await fetch(`/api/events/services/${serviceId}/slots?date=${value}`, { cache: "no-store" });
      const body: unknown = await response.json().catch(() => null);
      const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      if (!response.ok) {
        setError(typeof data.error === "string" ? data.error : "Times couldn't be loaded.");
        setSlots([]);
        return;
      }
      setSlots(Array.isArray(data.slots) ? data.slots.filter((slot): slot is string => typeof slot === "string") : []);
    } catch {
      setError("We couldn't reach CloverLoop. Check your connection.");
      setSlots([]);
    }
  }, [serviceId]);

  useEffect(() => {
    // Fetching availability for the selected date.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(date);
  }, [date, load]);

  return (
    <div className="events-slot-picker">
      <p className="events-slot-month">{monthLabel(days)}</p>
      <div className="events-slot-days">
        <button type="button" className="events-icon-button" aria-label="Previous week" disabled={weekStart <= today} onClick={() => setWeekStart(addDays(weekStart, -7))}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <div className="events-slot-day-list" role="listbox" aria-label="Choose a date">
          {days.map((day) => (
            <button
              key={day}
              type="button"
              role="option"
              aria-selected={day === date}
              className={day === date ? "is-selected" : ""}
              aria-label={dateParts(day).full}
              onClick={() => { setDate(day); setChoice(null); }}
            >
              <span>{dateParts(day).weekday}</span>
              <strong>{dateParts(day).day}</strong>
            </button>
          ))}
        </div>
        <button type="button" className="events-icon-button" aria-label="Next week" onClick={() => setWeekStart(addDays(weekStart, 7))}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="events-slot-zone">Times shown in {timezoneLabel(timezone)}</p>
      {slots === null ? (
        <p className="events-slot-status"><LoaderCircle className="spin" size={15} aria-hidden="true" /> Checking availability…</p>
      ) : error ? (
        <p className="events-slot-status is-error" role="alert">{error}</p>
      ) : slots.length ? (
        <div className="events-slot-grid" role="listbox" aria-label="Available times">
          {slots.map((slot) => (
            <button
              key={slot}
              type="button"
              role="option"
              aria-selected={choice === slot}
              className={choice === slot ? "is-selected" : ""}
              onClick={() => { setChoice(slot); if (!actionLabel) onPick(slot); }}
            >
              {timeLabel(slot, timezone)}
            </button>
          ))}
        </div>
      ) : (
        <p className="events-slot-status">No times left on this day. Try another date.</p>
      )}
      {actionLabel && choice ? (
        <AsyncActionButton
          type="button"
          className="button"
          pending={busy}
          pendingLabel="Updating booking..."
          onClick={() => onPick(choice)}
        >
          {actionLabel}
        </AsyncActionButton>
      ) : null}
    </div>
  );
}
