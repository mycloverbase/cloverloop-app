"use client";

import { LoaderCircle, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { saveServiceAction } from "@/app/dashboard/events/actions";
import { WEEKDAYS, type CreatorService } from "@/lib/events/dashboard";
import type { ServiceFormInput } from "@/lib/events/forms";
import type { AvailabilityRule } from "@/lib/events/slots";
import { COMMON_TIMEZONES, DEFAULT_TIMEZONE, minutesToLabel } from "@/lib/events/time";

const toMinutes = (value: string) => {
  const [hours, minutes] = value.split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : -1;
};

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function ServiceForm({ initial }: { initial?: CreatorService }) {
  const router = useRouter();
  const [form, setForm] = useState<ServiceFormInput>({
    id: initial?.id,
    name: initial?.name ?? "",
    description: initial?.description ?? "",
    durationMinutes: initial?.durationMinutes ?? 60,
    priceRupees: initial ? String(initial.pricePaise / 100) : "",
    format: initial?.format ?? "online",
    location: initial?.location ?? "",
    onlineLocation: initial?.onlineLocation ?? "",
    timezone: initial?.timezone || DEFAULT_TIMEZONE,
    bufferMinutes: initial?.bufferMinutes ?? 15,
    minNoticeHours: initial ? Math.round(initial.minNoticeMinutes / 60) : 12,
    maxAdvanceDays: initial?.maxAdvanceDays ?? 30,
    cancellationPolicy: initial?.cancellationPolicy ?? "Reschedule or cancel up to 24 hours before your session.",
    cancellationCutoffHours: initial?.cancellationCutoffHours ?? 24,
    availability: initial?.availability.length
      ? initial.availability
      : [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 600, endMinute: 1080 })),
    publish: initial ? initial.status === "published" : true,
  });
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (update: Partial<ServiceFormInput>) => setForm((current) => ({ ...current, ...update }));
  const setRule = (index: number, update: Partial<AvailabilityRule>) =>
    patch({ availability: form.availability.map((rule, i) => (i === index ? { ...rule, ...update } : rule)) });
  const fieldError = (field: string) => error?.field === field;

  async function save(publish: boolean, archive = false) {
    setBusy(true);
    setError(null);
    const result = await saveServiceAction({ ...form, publish }, archive).catch(() => ({ ok: false as const, message: "Your changes couldn't be saved. Please try again." }));
    setBusy(false);
    if (!result.ok) {
      setError({ field: "field" in result ? result.field : undefined, message: result.message });
      return;
    }
    router.push("/dashboard/events/manage");
    router.refresh();
  }

  return (
    <form className="dashboard-card events-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(true); }} noValidate>
      <h2>{initial ? "Edit" : "New"} one-to-one service</h2>
      <fieldset>
        <legend>Service</legend>
        <label className="events-field">
          <span>Service name</span>
          <input value={form.name} maxLength={120} placeholder="e.g. Guitar lesson, Portfolio review, Coaching call" onChange={(e) => patch({ name: e.target.value })} aria-invalid={fieldError("name")} />
        </label>
        <label className="events-field">
          <span>Description</span>
          <textarea rows={4} value={form.description} maxLength={5000} onChange={(e) => patch({ description: e.target.value })} />
        </label>
        <div className="events-grid-3">
          <label className="events-field">
            <span>Session length (minutes)</span>
            <input type="number" min={15} max={480} step={15} value={form.durationMinutes} onChange={(e) => patch({ durationMinutes: Number(e.target.value) })} aria-invalid={fieldError("duration")} />
          </label>
          <label className="events-field">
            <span>Price (₹)</span>
            <input inputMode="decimal" value={form.priceRupees} onChange={(e) => patch({ priceRupees: e.target.value })} aria-invalid={fieldError("price")} />
          </label>
          <label className="events-field">
            <span>Buffer between sessions (minutes)</span>
            <input type="number" min={0} max={240} step={5} value={form.bufferMinutes} onChange={(e) => patch({ bufferMinutes: Number(e.target.value) })} />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Where</legend>
        <div className="events-segmented" role="radiogroup" aria-label="Format">
          {(["online", "in_person"] as const).map((value) => (
            <label key={value} className={form.format === value ? "is-selected" : ""}>
              <input type="radio" name="service-format" checked={form.format === value} onChange={() => patch({ format: value })} />
              {value === "online" ? "Online" : "In person"}
            </label>
          ))}
        </div>
        {form.format === "online" ? (
          <label className="events-field">
            <span>Meeting link <em>Optional with Google Calendar connected</em></span>
            <input type="url" placeholder="https://" value={form.onlineLocation} maxLength={500} onChange={(e) => patch({ onlineLocation: e.target.value })} aria-invalid={fieldError("onlineLocation")} />
            <small>With Google Calendar connected, each booking gets its own Google Meet link. Links are only shared with confirmed customers.</small>
          </label>
        ) : (
          <label className="events-field">
            <span>Location</span>
            <input value={form.location} maxLength={500} onChange={(e) => patch({ location: e.target.value })} aria-invalid={fieldError("location")} />
            <small>Shared with confirmed customers only.</small>
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend>Availability</legend>
        <label className="events-field events-narrow">
          <span>Time zone</span>
          <select value={form.timezone} onChange={(e) => patch({ timezone: e.target.value })}>
            {[...new Set([form.timezone, ...COMMON_TIMEZONES])].map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}
          </select>
        </label>
        <ul className="events-availability" aria-label="Weekly availability">
          {form.availability.map((rule, index) => (
            <li key={index}>
              <select aria-label="Day" value={rule.weekday} onChange={(e) => setRule(index, { weekday: Number(e.target.value) })}>
                {WEEKDAY_ORDER.map((day) => <option key={day} value={day}>{WEEKDAYS[day]}</option>)}
              </select>
              <input type="time" aria-label="From" step={900} value={minutesToLabel(rule.startMinute)} onChange={(e) => setRule(index, { startMinute: toMinutes(e.target.value) })} />
              <span aria-hidden="true">to</span>
              <input type="time" aria-label="Until" step={900} value={minutesToLabel(Math.min(rule.endMinute, 1439))} onChange={(e) => setRule(index, { endMinute: toMinutes(e.target.value) })} />
              <button type="button" className="events-icon-button" aria-label={`Remove ${WEEKDAYS[rule.weekday]} window`} onClick={() => patch({ availability: form.availability.filter((_, i) => i !== index) })}>
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="button button-secondary events-add" onClick={() => patch({ availability: [...form.availability, { weekday: 1, startMinute: 600, endMinute: 1020 }] })}>
          <Plus size={15} aria-hidden="true" /> Add available time
        </button>
        {fieldError("availability") ? <p className="events-field-error" role="alert">{error?.message}</p> : null}
        <div className="events-grid-2">
          <label className="events-field">
            <span>Minimum notice (hours)</span>
            <input type="number" min={0} max={720} value={form.minNoticeHours} onChange={(e) => patch({ minNoticeHours: Number(e.target.value) })} />
          </label>
          <label className="events-field">
            <span>Book up to (days ahead)</span>
            <input type="number" min={1} max={365} value={form.maxAdvanceDays} onChange={(e) => patch({ maxAdvanceDays: Number(e.target.value) })} />
          </label>
        </div>
        <p className="order-muted">Times already busy in your Google Calendar, your other bookings and your events are hidden automatically.</p>
      </fieldset>

      <fieldset>
        <legend>Cancellations</legend>
        <div className="events-grid-2">
          <label className="events-field">
            <span>Customers can cancel or reschedule until (hours before)</span>
            <input type="number" min={0} max={720} value={form.cancellationCutoffHours} onChange={(e) => patch({ cancellationCutoffHours: Number(e.target.value) })} />
          </label>
        </div>
        <label className="events-field">
          <span>Cancellation policy</span>
          <textarea rows={2} value={form.cancellationPolicy} maxLength={1000} onChange={(e) => patch({ cancellationPolicy: e.target.value })} />
        </label>
      </fieldset>

      {error && !fieldError("availability") ? <p className="dashboard-message dashboard-message-error" role="alert">{error.message}</p> : null}
      <div className="events-form-actions">
        <button type="submit" className="button" disabled={busy}>
          {busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : null} {initial?.status === "published" ? "Save changes" : "Publish"}
        </button>
        {initial?.status !== "published" ? (
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => void save(false)}>Save as draft</button>
        ) : (
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => void save(false)}>Unpublish</button>
        )}
        {initial && initial.status !== "archived" ? (
          <button type="button" className="events-link-danger" disabled={busy} onClick={() => void save(false, true)}>Archive service</button>
        ) : null}
      </div>
    </form>
  );
}
