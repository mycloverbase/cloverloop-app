"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { CheckCircle2, Clock, Lock, MessageCircle, Send, Sparkles } from "lucide-react";
import { joinAutoDmWaitlistAction } from "@/app/dashboard/auto-dm/actions";
import { AUTO_DM_USE_CASE_MAX, type AutoDmWaitlistEntry } from "@/lib/auto-dm";
import "./auto-dm.css";

const joinedDate = (value: string) =>
  new Date(value).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

export function AutoDm({
  isPro,
  entry,
  creatorName,
  email,
}: {
  isPro: boolean;
  entry: AutoDmWaitlistEntry | null;
  creatorName: string;
  email: string;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [joined, setJoined] = useState<AutoDmWaitlistEntry | null>(entry);
  const [handle, setHandle] = useState("");
  const [useCase, setUseCase] = useState("");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const handleRef = useRef<HTMLInputElement>(null);

  function openForm() {
    setFormOpen(true);
    requestAnimationFrame(() => handleRef.current?.focus());
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await joinAutoDmWaitlistAction(data);
      if (!result.ok) {
        setError({ message: result.message, field: result.field });
        if (result.message.includes("already")) {
          setJoined({ instagramUsername: handle.replace(/^@/, "").toLowerCase(), useCase: useCase || null, status: "waiting", createdAt: new Date().toISOString() });
        }
        return;
      }
      setJoined({ instagramUsername: handle.trim().replace(/^@/, "").toLowerCase(), useCase: useCase.trim() || null, status: "waiting", createdAt: new Date().toISOString() });
    });
  }

  return (
    <div className="dashboard-page-content auto-dm-page">
      <header className="dashboard-page-heading">
        <div>
          <span className="eyebrow">Pro Creator · Coming soon</span>
          <h1>Auto DM</h1>
          <p>Automatically engage with your Instagram audience, deliver resources, and grow your creator business through intelligent DMs.</p>
        </div>
      </header>

      <section className="dashboard-card auto-dm-hero" aria-labelledby="auto-dm-hero-title">
        <div className="auto-dm-hero-icon"><MessageCircle size={26} aria-hidden="true" /></div>
        <div className="auto-dm-hero-copy">
          <div className="auto-dm-badges">
            <span className="auto-dm-badge is-soon"><Clock size={13} aria-hidden="true" /> Coming soon</span>
            <span className="auto-dm-badge is-pro"><Sparkles size={13} aria-hidden="true" /> Pro Creator</span>
          </div>
          <h2 id="auto-dm-hero-title">Turn comments into conversations</h2>
          <ul className="auto-dm-points">
            <li>Reply to a keyword comment with a DM that delivers your resource.</li>
            <li>Send your Lead Magnets and product links where your audience already is.</li>
            <li>Grow your email list from Instagram without copying and pasting.</li>
          </ul>
          <p className="auto-dm-note">Auto DM isn&apos;t live yet, so nothing is connected or sent from your Instagram account. Join the waitlist to get early access.</p>
        </div>
      </section>

      {!isPro ? (
        <section className="dashboard-card auto-dm-locked" aria-labelledby="auto-dm-locked-title">
          <span className="auto-dm-locked-icon"><Lock size={18} aria-hidden="true" /></span>
          <div>
            <h2 id="auto-dm-locked-title">Auto DM is part of Pro Creator</h2>
            <p>Upgrade to Pro Creator to join the waitlist and get early access when Auto DM launches.</p>
          </div>
          <Link className="button" href="/dashboard/billing">Upgrade to Pro</Link>
        </section>
      ) : joined ? (
        <section className="dashboard-card auto-dm-joined" aria-labelledby="auto-dm-joined-title" role="status">
          <CheckCircle2 size={24} aria-hidden="true" />
          <div>
            <h2 id="auto-dm-joined-title">You&apos;re on the waitlist</h2>
            <p>
              We&apos;ll email <strong>{email}</strong> when Auto DM is ready for <strong>@{joined.instagramUsername}</strong>.
              {" "}Joined {joinedDate(joined.createdAt)}.
            </p>
          </div>
        </section>
      ) : !formOpen ? (
        <div className="auto-dm-cta">
          <button type="button" className="button auto-dm-join" onClick={openForm}>
            <Send size={16} aria-hidden="true" /> Join the Waitlist
          </button>
        </div>
      ) : (
        <form className="dashboard-card auto-dm-form" onSubmit={submit} aria-labelledby="auto-dm-form-title" noValidate>
          <h2 id="auto-dm-form-title">Join the Auto DM waitlist</h2>
          <dl className="auto-dm-account">
            <div><dt>Creator</dt><dd>{creatorName}</dd></div>
            <div><dt>Email</dt><dd>{email}</dd></div>
          </dl>
          <label className="dashboard-field">
            <span>Instagram username</span>
            <div className="auto-dm-handle">
              <span aria-hidden="true">@</span>
              <input
                ref={handleRef}
                name="instagram_username"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={31}
                required
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
                aria-invalid={error?.field === "instagram_username"}
                aria-describedby={error?.field === "instagram_username" ? "auto-dm-handle-error" : undefined}
              />
            </div>
            {error?.field === "instagram_username" ? <small id="auto-dm-handle-error" className="auto-dm-error">{error.message}</small> : null}
          </label>
          <label className="dashboard-field">
            <span>How would you use Auto DM? <em>Optional</em></span>
            <textarea
              name="use_case"
              rows={4}
              maxLength={AUTO_DM_USE_CASE_MAX}
              value={useCase}
              onChange={(event) => setUseCase(event.target.value)}
              placeholder="For example: send my free preset pack to anyone who comments PRESETS."
              aria-invalid={error?.field === "use_case"}
            />
            <small>{useCase.length.toLocaleString("en-IN")} / {AUTO_DM_USE_CASE_MAX.toLocaleString("en-IN")}</small>
          </label>
          {error && !error.field ? <p className="dashboard-message dashboard-message-error" role="alert">{error.message}</p> : null}
          <div className="auto-dm-actions">
            <button type="submit" className="button" disabled={pending}>
              {pending ? "Joining…" : "Join the Waitlist"}
            </button>
            <button type="button" className="button button-secondary" onClick={() => setFormOpen(false)} disabled={pending}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
