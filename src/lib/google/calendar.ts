import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/site";
import type { BusyInterval } from "@/lib/events/slots";

type AdminClient = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

/**
 * Minimal Google permissions: create/update the events CloverLoop books, and read free/busy times
 * (not event details). openid + email identify which Google account is connected.
 */
export const GOOGLE_CALENDAR_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
];

export class GoogleCalendarError extends Error {
  constructor(readonly code: "not_configured" | "not_connected" | "revoked" | "api_error" | "invalid_response", readonly status = 0) {
    super(`Google Calendar: ${code}`);
    this.name = "GoogleCalendarError";
  }
}

export type GoogleOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string };
export type GoogleCalendarAccess = { accessToken: string; calendarId: string };

export function getGoogleOAuthConfig(): GoogleOAuthConfig | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !encryptionKey()) return null;
  return { clientId, clientSecret, redirectUri: new URL("/api/google/calendar/callback", SITE_URL).toString() };
}

function encryptionKey(): Buffer | null {
  const raw = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

export function encryptGoogleToken(token: string, creatorId: string, purpose: "access" | "refresh"): string {
  const key = encryptionKey();
  if (!key) throw new GoogleCalendarError("not_configured");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`cloverloop-google:${creatorId}:${purpose}:v1`));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptGoogleToken(value: string, creatorId: string, purpose: "access" | "refresh"): string {
  const key = encryptionKey();
  const [version, iv, tag, data] = value.split(".");
  if (!key || version !== "v1" || !iv || !tag || !data) throw new GoogleCalendarError("not_configured");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(`cloverloop-google:${creatorId}:${purpose}:v1`));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

export function buildGoogleAuthorizationUrl(config: GoogleOAuthConfig, state: string): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: GOOGLE_CALENDAR_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  }).toString();
  return url.toString();
}

async function googleFetch(url: string, init: RequestInit = {}, timeoutMs = 8_000): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, cache: "no-store", signal: controller.signal });
  } catch {
    throw new GoogleCalendarError("api_error");
  } finally {
    clearTimeout(timeout);
  }
}

function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof payload.email === "string" && payload.email_verified !== false ? payload.email.slice(0, 254) : null;
  } catch {
    return null;
  }
}

export async function exchangeGoogleCode(config: GoogleOAuthConfig, code: string) {
  const response = await googleFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !body || typeof body.access_token !== "string" || typeof body.refresh_token !== "string") {
    throw new GoogleCalendarError("invalid_response", response.status);
  }
  const scope = typeof body.scope === "string" ? body.scope : "";
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + Math.max(Number(body.expires_in) || 0, 60) * 1000 - 60_000).toISOString(),
    scope,
    email: emailFromIdToken(body.id_token),
    hasRequiredScopes: GOOGLE_CALENDAR_SCOPES.filter((value) => value.startsWith("https://")).every((value) => scope.split(" ").includes(value)),
  };
}

/** A usable access token for the creator's calendar, refreshing it when needed. */
export async function getGoogleCalendarAccess(admin: AdminClient, creatorId: string): Promise<GoogleCalendarAccess | null> {
  const config = getGoogleOAuthConfig();
  if (!config) return null;
  const { data: row, error } = await admin
    .from("creator_google_calendar_connections")
    .select("calendar_id,access_token_encrypted,refresh_token_encrypted,token_expires_at,status")
    .eq("creator_id", creatorId)
    .maybeSingle();
  if (error) throw new GoogleCalendarError("api_error");
  if (!row || row.status !== "connected") return null;

  if (row.access_token_encrypted && row.token_expires_at && Date.parse(row.token_expires_at) > Date.now() + 60_000) {
    return { accessToken: decryptGoogleToken(row.access_token_encrypted, creatorId, "access"), calendarId: row.calendar_id };
  }
  const response = await googleFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: decryptGoogleToken(row.refresh_token_encrypted, creatorId, "refresh"),
      grant_type: "refresh_token",
    }),
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !body || typeof body.access_token !== "string") {
    const revoked = body?.error === "invalid_grant";
    await admin.from("creator_google_calendar_connections")
      .update({ status: revoked ? "revoked" : "error", last_error_code: revoked ? "invalid_grant" : `refresh_http_${response.status}` })
      .eq("creator_id", creatorId);
    throw new GoogleCalendarError(revoked ? "revoked" : "api_error", response.status);
  }
  const expiresAt = new Date(Date.now() + Math.max(Number(body.expires_in) || 0, 60) * 1000 - 60_000).toISOString();
  await admin.from("creator_google_calendar_connections")
    .update({ access_token_encrypted: encryptGoogleToken(body.access_token, creatorId, "access"), token_expires_at: expiresAt, last_error_code: null })
    .eq("creator_id", creatorId);
  return { accessToken: body.access_token, calendarId: row.calendar_id };
}

async function calendarRequest<T>(access: GoogleCalendarAccess, path: string, init: RequestInit = {}): Promise<T | null> {
  const response = await googleFetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${access.accessToken}`, "Content-Type": "application/json", ...init.headers },
  });
  if (response.status === 204) return null;
  if (response.status === 401) throw new GoogleCalendarError("revoked", 401);
  if (!response.ok) throw new GoogleCalendarError("api_error", response.status);
  return await response.json().catch(() => {
    throw new GoogleCalendarError("invalid_response", response.status);
  }) as T;
}

/** Busy periods on the creator's calendar. Throws when Google can't answer: never assume free. */
export async function queryGoogleBusy(access: GoogleCalendarAccess, fromIso: string, toIso: string): Promise<BusyInterval[]> {
  const result = await calendarRequest<{ calendars?: Record<string, { busy?: BusyInterval[]; errors?: unknown[] }> }>(access, "/freeBusy", {
    method: "POST",
    body: JSON.stringify({ timeMin: fromIso, timeMax: toIso, items: [{ id: access.calendarId }] }),
  });
  const calendar = result?.calendars?.[access.calendarId];
  if (!calendar || (calendar.errors && calendar.errors.length) || !Array.isArray(calendar.busy)) {
    throw new GoogleCalendarError("invalid_response");
  }
  return calendar.busy.filter((interval) => typeof interval.start === "string" && typeof interval.end === "string");
}

type GoogleEvent = {
  id?: string;
  conferenceData?: {
    createRequest?: { status?: { statusCode?: string } };
    entryPoints?: { entryPointType?: string; uri?: string }[];
  };
};

/** The Meet link, only once Google reports the conference as created. */
export function meetingFromGoogleEvent(event: GoogleEvent | null): { meetUrl: string | null; pending: boolean; failed: boolean } {
  const status = event?.conferenceData?.createRequest?.status?.statusCode;
  const uri = event?.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
  const meetUrl = typeof uri === "string" && /^https:\/\/meet\.google\.com\/[a-z0-9-]+$/i.test(uri) ? uri : null;
  if (meetUrl && (status === undefined || status === "success")) return { meetUrl, pending: false, failed: false };
  return { meetUrl: null, pending: status === "pending", failed: status === "failure" || (!status && !meetUrl) };
}

export async function createGoogleBookingEvent(
  access: GoogleCalendarAccess,
  booking: {
    requestId: string;
    summary: string;
    description: string;
    startIso: string;
    endIso: string;
    timezone: string;
    attendeeEmail: string;
    location: string | null;
    withMeet: boolean;
  },
) {
  const query = new URLSearchParams({ sendUpdates: "all", ...(booking.withMeet ? { conferenceDataVersion: "1" } : {}) });
  const event = await calendarRequest<GoogleEvent>(access, `/calendars/${encodeURIComponent(access.calendarId)}/events?${query}`, {
    method: "POST",
    body: JSON.stringify({
      summary: booking.summary,
      description: booking.description,
      start: { dateTime: booking.startIso, timeZone: booking.timezone },
      end: { dateTime: booking.endIso, timeZone: booking.timezone },
      attendees: [{ email: booking.attendeeEmail }],
      ...(booking.location ? { location: booking.location } : {}),
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false,
      ...(booking.withMeet
        ? { conferenceData: { createRequest: { requestId: booking.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } } }
        : {}),
    }),
  });
  if (!event?.id) throw new GoogleCalendarError("invalid_response");
  return { eventId: event.id, ...meetingFromGoogleEvent(booking.withMeet ? event : null) };
}

export async function getGoogleEvent(access: GoogleCalendarAccess, eventId: string) {
  const event = await calendarRequest<GoogleEvent>(access, `/calendars/${encodeURIComponent(access.calendarId)}/events/${encodeURIComponent(eventId)}`);
  return meetingFromGoogleEvent(event);
}

export async function updateGoogleEventTime(access: GoogleCalendarAccess, eventId: string, startIso: string, endIso: string, timezone: string) {
  await calendarRequest(access, `/calendars/${encodeURIComponent(access.calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
    method: "PATCH",
    body: JSON.stringify({ start: { dateTime: startIso, timeZone: timezone }, end: { dateTime: endIso, timeZone: timezone } }),
  });
}

export async function cancelGoogleEvent(access: GoogleCalendarAccess, eventId: string) {
  try {
    await calendarRequest(access, `/calendars/${encodeURIComponent(access.calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: "DELETE" });
  } catch (error) {
    // Already deleted in Google: nothing left to cancel.
    if (error instanceof GoogleCalendarError && (error.status === 404 || error.status === 410)) return;
    throw error;
  }
}

export async function revokeGoogleToken(token: string) {
  await googleFetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => undefined);
}
