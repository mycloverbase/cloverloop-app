"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowRight, ChevronDown, LoaderCircle, Mail } from "lucide-react";
import { track } from "@/lib/analytics";
import { createAuthCallbackUrl } from "@/lib/auth-callback-url";
import { safeInternalPath } from "@/lib/auth-redirect";
import { describeAuthError, validateAuthFields, type AuthFieldErrors } from "@/lib/auth-form-validation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  acceptCreatorAgreementAction,
  issueCreatorAgreementAcceptanceProofAction,
  recordCreatorAgreementAcceptanceAction,
} from "@/app/creator-agreement/actions";
import "./auth-form.css";

type AuthMode = "login" | "signup";
const AUTH_FLOW_KEY = "cloverloop-auth-flow";
const AUTH_METHOD_KEY = "cloverloop-auth-method";

export function AuthForm({ mode }: { mode: AuthMode }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const formId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Marketing consent is an explicit choice: never preselected.
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [agreementError, setAgreementError] = useState("");
  const [ageError, setAgeError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [emailOpen, setEmailOpen] = useState(false);
  const [pending, setPending] = useState<"" | "email" | "google">("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [agreementOpen, setAgreementOpen] = useState(false);
  const agreementDialogRef = useRef<HTMLDialogElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const consentRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const callbackError = searchParams.get("error");
  const consentRequired = searchParams.get("consent") === "required";
  const accountDeleted = searchParams.get("account") === "deleted";
  const sessionClearFailed = searchParams.get("session") === "clear-failed";
  const requestedUsername = searchParams.get("username")?.trim() ?? "";
  const storefrontUsername =
    requestedUsername.length <= 30 &&
    /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{1,28}[a-zA-Z0-9])$/.test(requestedUsername)
      ? requestedUsername
      : "";
  const onboardingPath = storefrontUsername
    ? `/onboarding?flow=signup&username=${encodeURIComponent(storefrontUsername)}`
    : "/onboarding?flow=signup";
  const busy = pending !== "";
  const panelId = `${formId}-email`;

  useEffect(() => {
    const dialog = agreementDialogRef.current;
    if (!dialog) return;
    if (agreementOpen && !dialog.open) dialog.showModal();
    if (!agreementOpen && dialog.open) dialog.close();
  }, [agreementOpen]);

  useEffect(() => {
    if (callbackError === "callback" || callbackError === "configuration" || callbackError === "consent") {
      window.localStorage.removeItem(AUTH_FLOW_KEY);
      window.localStorage.removeItem(AUTH_METHOD_KEY);
    }
  }, [callbackError]);

  useEffect(() => {
    if (emailOpen) emailInputRef.current?.focus();
  }, [emailOpen]);

  function validateCreatorConsent() {
    setAgreementError(agreementAccepted ? "" : "Please accept the Creator Agreement to continue.");
    setAgeError(ageConfirmed ? "" : "Please confirm that you are at least 18 years old to continue.");
    setError("");
    const ok = agreementAccepted && ageConfirmed;
    if (!ok) {
      consentRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      consentRef.current?.querySelector<HTMLInputElement>("input[aria-invalid='true'], input:not(:checked)")?.focus();
    }
    return ok;
  }

  function clearAuthFlow() {
    window.localStorage.removeItem(AUTH_FLOW_KEY);
    window.localStorage.removeItem(AUTH_METHOD_KEY);
  }

  async function finishAgreement(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !validateCreatorConsent()) return;
    submittingRef.current = true;
    setPending("email");
    try {
      const acceptance = await acceptCreatorAgreementAction(agreementAccepted, ageConfirmed);
      if (!acceptance.ok) {
        setError(acceptance.message);
        return;
      }
      router.replace(safeInternalPath(searchParams.get("next")));
      router.refresh();
    } catch (acceptanceError) {
      console.error("Could not complete Creator Agreement acceptance after Google sign-in.", acceptanceError);
      setError("Agreement acceptance could not be recorded. Please try again.");
    } finally {
      submittingRef.current = false;
      setPending("");
    }
  }

  async function submitEmail(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    const errors = validateAuthFields(mode, email, password);
    setFieldErrors(errors);
    const consentOk = mode === "signup" ? validateCreatorConsent() : true;
    if (Object.keys(errors).length || !consentOk) {
      if (errors.email || errors.password) {
        document.getElementById(errors.email ? `${formId}-email-input` : `${formId}-password-input`)?.focus();
      }
      return;
    }
    submittingRef.current = true;
    setPending("email");
    setError("");
    setMessage("");
    try {
      const supabase = createSupabaseBrowserClient();
      window.localStorage.setItem(AUTH_FLOW_KEY, mode);
      window.localStorage.setItem(AUTH_METHOD_KEY, "email");
      if (mode === "signup") {
        const proofResult = await issueCreatorAgreementAcceptanceProofAction(agreementAccepted, ageConfirmed);
        if (!proofResult.ok) {
          setError(proofResult.message);
          return;
        }
        const { data, error: authError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              ...(storefrontUsername ? { storefront_username: storefrontUsername } : {}),
              marketing_emails: marketingConsent,
              ...(marketingConsent ? { marketing_consent_at: new Date().toISOString(), marketing_consent_source: "signup_email" } : {}),
            },
            emailRedirectTo: createAuthCallbackUrl(window.location.origin, onboardingPath, marketingConsent),
          },
        });
        if (authError) throw authError;
        if (data.session) {
          const acceptance = await recordCreatorAgreementAcceptanceAction();
          if (!acceptance.ok) {
            const acceptancePath = new URL("/creator-agreement/accept", window.location.origin);
            acceptancePath.searchParams.set("next", onboardingPath);
            acceptancePath.searchParams.set("error", "save");
            router.replace(`${acceptancePath.pathname}${acceptancePath.search}`);
            router.refresh();
            return;
          }
          if (marketingConsent) {
            const { error: consentError } = await supabase.rpc("save_my_marketing_consent", {
              requested_consent: true,
              consent_source: "signup_email",
            });
            if (consentError) console.error("Could not record marketing consent after sign-up.", { code: consentError.code });
          }
          let referralSaved = true;
          try {
            const referralResponse = await fetch("/api/founder-referral", { method: "POST", cache: "no-store" });
            referralSaved = referralResponse.ok;
          } catch (referralError) {
            console.error("Could not finish founder referral attribution after account creation.", referralError);
            referralSaved = false;
          }
          const destination = new URL(onboardingPath, window.location.origin);
          if (!referralSaved) destination.searchParams.set("referral", "save-error");
          router.replace(`${destination.pathname}${destination.search}`);
          router.refresh();
          return;
        }
        setMessage("Check your email for a verification link to finish creating your account.");
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
        router.replace(safeInternalPath(searchParams.get("next")));
        router.refresh();
        return;
      }
    } catch (authError) {
      clearAuthFlow();
      const described = describeAuthError(mode, authError);
      if (described.field) setFieldErrors({ [described.field]: described.message });
      else setError(described.message);
    } finally {
      submittingRef.current = false;
      setPending("");
    }
  }

  async function signInWithGoogle() {
    if (submittingRef.current) return;
    if (mode === "signup" && !validateCreatorConsent()) return;
    submittingRef.current = true;
    setPending("google");
    setError("");
    try {
      const supabase = createSupabaseBrowserClient();
      const next = mode === "signup" ? onboardingPath : searchParams.get("next") || "/dashboard";
      const safeNext = safeInternalPath(next);
      track("google_oauth_initiation", { mode });
      window.localStorage.setItem(AUTH_FLOW_KEY, mode);
      window.localStorage.setItem(AUTH_METHOD_KEY, "google");
      const proofResult = mode === "signup"
        ? await issueCreatorAgreementAcceptanceProofAction(agreementAccepted, ageConfirmed)
        : null;
      if (proofResult && !proofResult.ok) {
        setError(proofResult.message);
        submittingRef.current = false;
        setPending("");
        return;
      }
      // Sign-up records the explicit choice; log-in never changes an existing preference.
      const callbackUrl = createAuthCallbackUrl(
        window.location.origin,
        safeNext,
        mode === "signup" ? marketingConsent : undefined,
      );
      const { error: authError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callbackUrl },
      });
      if (authError) throw authError;
    } catch (authError) {
      clearAuthFlow();
      setError(authError instanceof Error ? authError.message : "Google sign-in could not be started.");
      submittingRef.current = false;
      setPending("");
    }
  }

  const visibleError =
    error ||
    (callbackError === "callback"
      ? "Authentication could not be completed. Check the Supabase redirect configuration and try again."
      : callbackError === "configuration"
        ? "Authentication is not configured yet. Contact the CloverLoop team."
        : callbackError === "consent"
          ? "Your marketing preference could not be saved. Please sign in again and update it in Account settings."
          : "");

  const creatorConsents = (
    <>
      <label className="auth-legal-consent">
        <input
          type="checkbox"
          name="creator_agreement_accepted"
          checked={agreementAccepted}
          aria-describedby={agreementError ? "creator-agreement-error" : undefined}
          aria-invalid={Boolean(agreementError)}
          onChange={(event) => {
            setAgreementAccepted(event.target.checked);
            if (event.target.checked) setAgreementError("");
          }}
        />
        <span>
          I agree to the{" "}
          <button type="button" className="auth-agreement-link" onClick={() => setAgreementOpen(true)}>
            CloverLoop Creator Agreement
          </button>.
        </span>
      </label>
      {agreementError ? (
        <small id="creator-agreement-error" className="auth-consent-error" role="alert">{agreementError}</small>
      ) : null}
      <label className="auth-legal-consent auth-age-consent">
        <input
          type="checkbox"
          name="age_confirmed"
          checked={ageConfirmed}
          aria-describedby={ageError ? "creator-age-error" : undefined}
          aria-invalid={Boolean(ageError)}
          onChange={(event) => {
            setAgeConfirmed(event.target.checked);
            if (event.target.checked) setAgeError("");
          }}
        />
        <span>I confirm that I am at least 18 years old.</span>
      </label>
      {ageError ? (
        <small id="creator-age-error" className="auth-consent-error" role="alert">{ageError}</small>
      ) : null}
    </>
  );

  // Shared by Google and email sign-up: below the choices, or inside the email form when it is open.
  const signupConsents = (
    <div ref={consentRef} className="auth-consent-group">
      {creatorConsents}
      <label className="auth-marketing-consent">
        <input
          type="checkbox"
          name="marketing_consent"
          checked={marketingConsent}
          onChange={(event) => setMarketingConsent(event.target.checked)}
        />
        <span>Send me occasional news about CloverLoop plans, updates and resources. Optional, and you can unsubscribe at any time.</span>
      </label>
    </div>
  );

  return (
    <div className="auth-form-wrap">
      {accountDeleted && (
        <p className="form-message form-success" role="status">
          Your CloverLoop account has been deleted. Create a new account to start over.
          {sessionClearFailed ? " This browser session could not be cleared automatically; close this tab before continuing." : ""}
        </p>
      )}
      {mode === "signup" && storefrontUsername && (
        <p className="storefront-username-note" role="note">
          Your selected store address: <strong>cloverloop.in/{storefrontUsername}</strong>
        </p>
      )}

      {consentRequired ? (
        <form className="auth-form" onSubmit={finishAgreement}>
          <p className="form-message">Confirm your agreement and age to finish setting up your account.</p>
          <div ref={consentRef} className="auth-consent-group">{creatorConsents}</div>
          {visibleError && <p className="form-message form-error" role="alert">{visibleError}</p>}
          <button type="submit" className="button auth-submit" disabled={busy}>
            {busy ? <LoaderCircle className="spin" size={18} aria-hidden="true" /> : null}
            Continue <ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
      ) : (
        <>
          <button type="button" className="google-button" disabled={busy} onClick={signInWithGoogle}>
            {pending === "google" ? <LoaderCircle className="spin" size={18} aria-hidden="true" /> : <GoogleMark />}
            Continue with Google
          </button>
          <div className="auth-divider"><span>or</span></div>
          <button
            type="button"
            className={`auth-email-toggle${emailOpen ? " is-open" : ""}`}
            aria-expanded={emailOpen}
            aria-controls={panelId}
            disabled={busy}
            onClick={() => {
              setEmailOpen((open) => !open);
              setFieldErrors({});
            }}
          >
            <Mail size={18} aria-hidden="true" />
            Continue with Email
            <ChevronDown className="auth-email-chevron" size={17} aria-hidden="true" />
          </button>

          <form
            id={panelId}
            className="auth-form auth-email-panel"
            onSubmit={submitEmail}
            noValidate
            hidden={!emailOpen}
          >
            <label htmlFor={`${formId}-email-input`}>Email address</label>
            <input
              ref={emailInputRef}
              id={`${formId}-email-input`}
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              value={email}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? `${formId}-email-error` : undefined}
              onChange={(event) => {
                setEmail(event.target.value);
                if (fieldErrors.email) setFieldErrors((current) => ({ ...current, email: undefined }));
              }}
            />
            {fieldErrors.email ? (
              <small id={`${formId}-email-error`} className="auth-field-error" role="alert">{fieldErrors.email}</small>
            ) : null}
            <label htmlFor={`${formId}-password-input`}>Password</label>
            <input
              id={`${formId}-password-input`}
              name="password"
              type="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={mode === "signup" ? 8 : undefined}
              required
              value={password}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={
                [fieldErrors.password ? `${formId}-password-error` : "", mode === "signup" ? `${formId}-password-hint` : ""]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onChange={(event) => {
                setPassword(event.target.value);
                if (fieldErrors.password) setFieldErrors((current) => ({ ...current, password: undefined }));
              }}
            />
            {fieldErrors.password ? (
              <small id={`${formId}-password-error`} className="auth-field-error" role="alert">{fieldErrors.password}</small>
            ) : mode === "signup" ? (
              <span id={`${formId}-password-hint`} className="field-hint">Use at least 8 characters.</span>
            ) : null}
            {mode === "login" && <Link className="forgot-link" href="/forgot-password">Forgot password?</Link>}
            {mode === "signup" && emailOpen ? signupConsents : null}
            {message && <p className="form-message form-success" role="status">{message}</p>}
            <button type="submit" className="button auth-submit" disabled={busy}>
              {pending === "email" ? <LoaderCircle className="spin" size={18} aria-hidden="true" /> : null}
              {pending === "email"
                ? mode === "signup" ? "Creating account…" : "Logging in…"
                : mode === "signup" ? "Create account" : "Log in"}
              {pending === "email" ? null : <ArrowRight size={17} aria-hidden="true" />}
            </button>
          </form>

          {mode === "signup" && !emailOpen ? signupConsents : null}
          {visibleError && <p className="form-message form-error auth-general-error" role="alert">{visibleError}</p>}
        </>
      )}

      <dialog
        ref={agreementDialogRef}
        className="auth-agreement-dialog"
        aria-label="CloverLoop Creator Agreement"
        onClose={() => setAgreementOpen(false)}
      >
        <button
          type="button"
          className="auth-agreement-dialog-close"
          aria-label="Close Creator Agreement"
          onClick={() => agreementDialogRef.current?.close()}
        >
          ×
        </button>
        <iframe title="CloverLoop Creator Agreement" src="/creator-agreement" />
      </dialog>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
      <path fill="#4285F4" d="M19.6 10.23c0-.68-.06-1.36-.18-2H10v3.8h5.39a4.62 4.62 0 0 1-2 3.03v2.48h3.23c1.9-1.75 2.98-4.33 2.98-7.31Z" />
      <path fill="#34A853" d="M10 20c2.7 0 4.97-.9 6.62-2.46l-3.23-2.48c-.9.6-2.05.95-3.39.95-2.6 0-4.81-1.76-5.6-4.13H1.06v2.55A10 10 0 0 0 10 20Z" />
      <path fill="#FBBC05" d="M4.4 11.88a6 6 0 0 1 0-3.76V5.57H1.06a10 10 0 0 0 0 8.86l3.34-2.55Z" />
      <path fill="#EA4335" d="M10 3.99c1.47 0 2.78.5 3.82 1.5l2.86-2.87C14.96.99 12.7 0 10 0a10 10 0 0 0-8.94 5.57L4.4 8.12C5.19 5.75 7.4 3.99 10 3.99Z" />
    </svg>
  );
}
