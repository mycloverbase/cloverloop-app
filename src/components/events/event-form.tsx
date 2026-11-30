"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { cancelEventAction, saveEventAction } from "@/app/dashboard/events/actions";
import { ImageCropUploader } from "@/components/storefront/image-crop-uploader";
import type { CreatorEvent } from "@/lib/events/dashboard";
import type { EventFormInput, EventType } from "@/lib/events/forms";
import { COMMON_TIMEZONES, DEFAULT_TIMEZONE, isoToLocalInput } from "@/lib/events/time";

export function EventForm({
  eventType,
  initial,
  storefrontId,
  coverImageUrl,
  hasPaidBookings,
}: {
  eventType: EventType;
  initial?: CreatorEvent;
  storefrontId: string | null;
  coverImageUrl: string | null;
  hasPaidBookings: boolean;
}) {
  const router = useRouter();
  const timezone = initial?.timezone || DEFAULT_TIMEZONE;
  const [form, setForm] = useState<EventFormInput>({
    id: initial?.id,
    eventType: initial?.eventType ?? eventType,
    title: initial?.title ?? "",
    description: initial?.description ?? "",
    coverImagePath: initial?.coverImagePath ?? null,
    startsAtLocal: initial ? isoToLocalInput(initial.startsAt, timezone) : "",
    durationMinutes: initial?.durationMinutes ?? 90,
    timezone,
    format: initial?.format ?? (eventType === "workshop" ? "online" : "in_person"),
    venueName: initial?.venueName ?? "",
    venueAddress: initial?.venueAddress ?? "",
    onlineLocation: initial?.onlineLocation ?? "",
    priceRupees: initial ? String(initial.ticketPricePaise / 100) : "",
    capacity: initial?.capacity ?? 30,
    closesAtLocal: initial ? isoToLocalInput(initial.registrationClosesAt, timezone) : "",
    cancellationPolicy: initial?.cancellationPolicy ?? "Full refund if you cancel at least 24 hours before the start.",
    cancellationCutoffHours: initial?.cancellationCutoffHours ?? 24,
    publish: initial ? initial.status === "published" : true,
  });
  const [cover, setCover] = useState<string | null>(coverImageUrl);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const patch = (update: Partial<EventFormInput>) => setForm((current) => ({ ...current, ...update }));
  const isWorkshop = form.eventType === "workshop";
  const online = isWorkshop || form.format === "online";
  const fieldError = (field: string) => (error?.field === field ? error.message : null);

  async function submit(event: FormEvent<HTMLFormElement>, publish: boolean) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await saveEventAction({ ...form, publish }).catch(() => ({ ok: false as const, message: "Your changes couldn't be saved. Please try again." }));
    setBusy(false);
    if (!result.ok) {
      setError({ field: "field" in result ? result.field : undefined, message: result.message });
      return;
    }
    router.push("/dashboard/events/manage");
    router.refresh();
  }

  async function cancelEvent() {
    if (!initial) return;
    setBusy(true);
    const result = await cancelEventAction(initial.id, cancelReason).catch(() => ({ ok: false as const, message: "The event couldn't be cancelled." }));
    setBusy(false);
    setError(result.ok ? null : { message: result.message });
    if (result.ok) {
      router.push("/dashboard/events/manage");
      router.refresh();
    }
  }

  return (
    <form className="dashboard-card events-form" onSubmit={(event) => void submit(event, true)} noValidate>
      <h2>{initial ? "Edit" : "New"} {isWorkshop ? "online workshop" : "live show"}</h2>
      {hasPaidBookings ? (
        <p className="events-form-note">People have paid for this event, so the date, price and capacity can&apos;t be lowered. You can still update the description, link and venue details.</p>
      ) : null}

      <fieldset>
        <legend>Details</legend>
        <label className="events-field">
          <span>Title</span>
          <input value={form.title} maxLength={120} onChange={(e) => patch({ title: e.target.value })} aria-invalid={Boolean(fieldError("title"))} required />
        </label>
        <label className="events-field">
          <span>Description</span>
          <textarea rows={5} value={form.description} maxLength={5000} onChange={(e) => patch({ description: e.target.value })} />
        </label>
        <div className="events-field">
          <span>Cover image <em>Optional</em></span>
          <ImageCropUploader
            kind="product"
            storefrontId={storefrontId}
            imageUrl={cover}
            onUploaded={(path, url) => { patch({ coverImagePath: path }); setCover(url); }}
            onRemove={() => { patch({ coverImagePath: null }); setCover(null); }}
            onError={(message) => setError({ message })}
          />
        </div>
      </fieldset>

      <fieldset>
        <legend>When</legend>
        <div className="events-grid-3">
          <label className="events-field">
            <span>Date and start time</span>
            <input type="datetime-local" value={form.startsAtLocal} onChange={(e) => patch({ startsAtLocal: e.target.value })} aria-invalid={Boolean(fieldError("startsAt"))} required />
          </label>
          <label className="events-field">
            <span>Duration (minutes)</span>
            <input type="number" min={15} max={1440} step={15} value={form.durationMinutes} onChange={(e) => patch({ durationMinutes: Number(e.target.value) })} />
          </label>
          <label className="events-field">
            <span>Time zone</span>
            <select value={form.timezone} onChange={(e) => patch({ timezone: e.target.value })}>
              {[...new Set([form.timezone, ...COMMON_TIMEZONES])].map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}
            </select>
          </label>
        </div>
        <label className="events-field">
          <span>Registration closes <em>Optional, defaults to the start time</em></span>
          <input type="datetime-local" value={form.closesAtLocal} onChange={(e) => patch({ closesAtLocal: e.target.value })} aria-invalid={Boolean(fieldError("closesAt"))} />
        </label>
      </fieldset>

      <fieldset>
        <legend>Where</legend>
        {!isWorkshop ? (
          <div className="events-segmented" role="radiogroup" aria-label="Format">
            {(["in_person", "online"] as const).map((value) => (
              <label key={value} className={form.format === value ? "is-selected" : ""}>
                <input type="radio" name="format" checked={form.format === value} onChange={() => patch({ format: value })} />
                {value === "online" ? "Online" : "In person"}
              </label>
            ))}
          </div>
        ) : null}
        {online ? (
          <label className="events-field">
            <span>{isWorkshop ? "Online meeting link" : "Streaming or meeting link"}</span>
            <input type="url" inputMode="url" placeholder="https://" value={form.onlineLocation} maxLength={500} onChange={(e) => patch({ onlineLocation: e.target.value })} aria-invalid={Boolean(fieldError("onlineLocation"))} />
            <small>Private: only sent to confirmed attendees, never shown on your storefront.</small>
          </label>
        ) : (
          <div className="events-grid-2">
            <label className="events-field">
              <span>Venue name</span>
              <input value={form.venueName} maxLength={120} onChange={(e) => patch({ venueName: e.target.value })} aria-invalid={Boolean(fieldError("venue"))} />
            </label>
            <label className="events-field">
              <span>Venue address</span>
              <input value={form.venueAddress} maxLength={500} onChange={(e) => patch({ venueAddress: e.target.value })} aria-invalid={Boolean(fieldError("venue"))} />
            </label>
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend>Tickets</legend>
        <div className="events-grid-3">
          <label className="events-field">
            <span>Ticket price (₹)</span>
            <input inputMode="decimal" value={form.priceRupees} onChange={(e) => patch({ priceRupees: e.target.value })} aria-invalid={Boolean(fieldError("price"))} />
          </label>
          <label className="events-field">
            <span>Capacity</span>
            <input type="number" min={1} max={10000} value={form.capacity} onChange={(e) => patch({ capacity: Number(e.target.value) })} aria-invalid={Boolean(fieldError("capacity"))} />
          </label>
          <label className="events-field">
            <span>Customers can cancel until (hours before)</span>
            <input type="number" min={0} max={720} value={form.cancellationCutoffHours} onChange={(e) => patch({ cancellationCutoffHours: Number(e.target.value) })} />
          </label>
        </div>
        <label className="events-field">
          <span>Cancellation policy</span>
          <textarea rows={2} value={form.cancellationPolicy} maxLength={1000} onChange={(e) => patch({ cancellationPolicy: e.target.value })} />
          <small>Shown before booking and in confirmations. Refunds are issued by you from Razorpay.</small>
        </label>
      </fieldset>

      {error ? <p className="dashboard-message dashboard-message-error" role="alert">{error.message}</p> : null}
      <div className="events-form-actions">
        <button type="submit" className="button" disabled={busy}>
          {busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : null} {initial?.status === "published" ? "Save changes" : "Publish"}
        </button>
        {initial?.status !== "published" ? (
          <button type="button" className="button button-secondary" disabled={busy} onClick={(event) => void submit(event as unknown as FormEvent<HTMLFormElement>, false)}>
            Save as draft
          </button>
        ) : null}
      </div>

      {initial && initial.status !== "cancelled" ? (
        <div className="events-danger">
          {confirmCancel ? (
            <>
              <label className="events-field">
                <span>Reason for attendees</span>
                <input value={cancelReason} maxLength={500} onChange={(e) => setCancelReason(e.target.value)} placeholder="e.g. The venue is unavailable" />
              </label>
              <p className="order-muted">Every confirmed attendee is emailed. Refunds are due under your policy: issue them from Razorpay.</p>
              <div className="events-form-actions">
                <button type="button" className="button billing-danger" disabled={busy} onClick={() => void cancelEvent()}>Cancel event</button>
                <button type="button" className="button button-secondary" onClick={() => setConfirmCancel(false)}>Keep event</button>
              </div>
            </>
          ) : (
            <button type="button" className="events-link-danger" onClick={() => setConfirmCancel(true)}>Cancel this event…</button>
          )}
        </div>
      ) : null}
    </form>
  );
}
