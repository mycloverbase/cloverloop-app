import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildGoogleAuthorizationUrl,
  decryptGoogleToken,
  encryptGoogleToken,
  GOOGLE_CALENDAR_SCOPES,
  meetingFromGoogleEvent,
  queryGoogleBusy,
} from "@/lib/google/calendar";
import { buildBookingEmail, type BookingNotification } from "@/lib/events/notifications";

beforeEach(() => {
  vi.stubEnv("GOOGLE_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("BOOKING_LINK_SECRET", "booking-link-secret-that-is-long-enough!!");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Google OAuth", () => {
  it("asks only for free/busy and event permissions, with offline access", () => {
    const url = new URL(buildGoogleAuthorizationUrl({ clientId: "client", clientSecret: "secret", redirectUri: "https://cloverloop.test/cb" }, "state123"));
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(GOOGLE_CALENDAR_SCOPES);
    expect(GOOGLE_CALENDAR_SCOPES).not.toContain("https://www.googleapis.com/auth/calendar");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("state123");
  });

  it("encrypts tokens bound to the creator and purpose", () => {
    const sealed = encryptGoogleToken("refresh-token", "creator-a", "refresh");
    expect(sealed).not.toContain("refresh-token");
    expect(decryptGoogleToken(sealed, "creator-a", "refresh")).toBe("refresh-token");
    expect(() => decryptGoogleToken(sealed, "creator-b", "refresh")).toThrow();
    expect(() => decryptGoogleToken(sealed, "creator-a", "access")).toThrow();
  });
});

describe("Google Meet", () => {
  it("only reports a Meet link once the conference was created", () => {
    const ready = { conferenceData: { createRequest: { status: { statusCode: "success" } }, entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij" }] } };
    expect(meetingFromGoogleEvent(ready)).toEqual({ meetUrl: "https://meet.google.com/abc-defg-hij", pending: false, failed: false });
    expect(meetingFromGoogleEvent({ conferenceData: { createRequest: { status: { statusCode: "pending" } } } })).toEqual({ meetUrl: null, pending: true, failed: false });
    expect(meetingFromGoogleEvent({ conferenceData: { createRequest: { status: { statusCode: "failure" } } } }).failed).toBe(true);
    const spoofed = { conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://evil.example/meet" }] } };
    expect(meetingFromGoogleEvent(spoofed).meetUrl).toBeNull();
  });

  it("treats a calendar error as unknown availability, never as free", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ calendars: { primary: { errors: [{ reason: "backendError" }] } } })));
    await expect(queryGoogleBusy({ accessToken: "t", calendarId: "primary" }, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z")).rejects.toThrow();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    await expect(queryGoogleBusy({ accessToken: "t", calendarId: "primary" }, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z")).rejects.toThrow();
  });
});

describe("booking emails", () => {
  const base: BookingNotification = {
    notification_id: "n1", kind: "confirmation_customer", generation: 0, booking_id: "b1", booking_reference: "BK-1A2B3C4D",
    checkout_token_hash: "a".repeat(64), booking_type: "service", booking_status: "confirmed", refund_status: "none",
    customer_name: "Priya", customer_email: "priya@example.com", creator_email: "creator@example.com",
    starts_at: "2026-12-10T04:30:00.000Z", ends_at: "2026-12-10T05:15:00.000Z", timezone: "Asia/Kolkata", amount_paise: 150000,
    title: "Portfolio review", format: "online", venue: null, meeting_url: "https://meet.google.com/abc-defg-hij",
    meeting_setup_status: "ready", cancellation_policy: "Up to 12 hours before.", cancellation_reason: null,
    storefront_name: "Aanya", storefront_username: "aanya", contact_email: null,
  };

  it("sends the customer their reference, time, time zone, Meet link and a private manage link", () => {
    const email = buildBookingEmail(base)!;
    expect(email.to).toBe("priya@example.com");
    expect(email.text).toContain("BK-1A2B3C4D");
    expect(email.text).toContain("Asia/Kolkata");
    expect(email.text).toContain("https://meet.google.com/abc-defg-hij");
    expect(email.text).toMatch(/\/bookings\/manage#ref=BK-1A2B3C4D&token=[A-Za-z0-9_-]{43}/);
    expect(email.text).toContain("Up to 12 hours before.");
  });

  it("never sends a meeting link for a booking that isn't confirmed", () => {
    const email = buildBookingEmail({ ...base, kind: "cancellation_customer", booking_status: "cancelled", meeting_url: "https://meet.google.com/abc-defg-hij" })!;
    expect(email.text).not.toContain("meet.google.com");
  });

  it("tells the creator about refunds and gives them the customer's details", () => {
    const email = buildBookingEmail({ ...base, kind: "cancellation_creator", booking_status: "cancelled", refund_status: "required" })!;
    expect(email.to).toBe("creator@example.com");
    expect(email.text).toContain("priya@example.com");
    expect(email.text).toMatch(/Razorpay dashboard/);
    expect(email.text).toContain("/dashboard/events/bookings/b1");
  });
});
