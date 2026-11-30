import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  checkFreeProductRateLimit: vi.fn(),
  getRazorpayCheckoutConnection: vi.fn(),
  razorpayApiRequest: vi.fn(),
  getGoogleCalendarAccess: vi.fn(),
  queryGoogleBusy: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.createSupabaseAdminClient }));
vi.mock("@/lib/free-products/server", () => ({ checkFreeProductRateLimit: mocks.checkFreeProductRateLimit }));
vi.mock("@/lib/razorpay/oauth", () => ({ getRazorpayOAuthMode: () => "test" }));
vi.mock("@/lib/razorpay/checkout", () => ({
  getRazorpayCheckoutConnection: mocks.getRazorpayCheckoutConnection,
  razorpayApiRequest: mocks.razorpayApiRequest,
  isRazorpayCheckoutEnabled: () => true,
  isRazorpayPartnerWebhookFulfillmentEnabled: () => true,
  hashCheckoutToken: (token: string) => createHash("sha256").update(token).digest("hex"),
  isValidCheckoutToken: (token: unknown) => typeof token === "string" && token.length >= 32,
  normalizeCustomerEmail: (email: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? email.trim().toLowerCase() : null),
}));
vi.mock("@/lib/google/calendar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/calendar")>()),
  getGoogleCalendarAccess: mocks.getGoogleCalendarAccess,
  queryGoogleBusy: mocks.queryGoogleBusy,
}));

import { POST as book } from "@/app/api/events/book/route";
import { POST as confirm } from "@/app/api/events/bookings/confirm/route";
import { POST as manage } from "@/app/api/events/bookings/manage/route";
import { GET as slots } from "@/app/api/events/services/[serviceId]/slots/route";

const eventId = "95ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const serviceId = "a5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const bookingId = "b5ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const token = "85ab1e94-38c3-4f4f-a20d-fc2f9192b33e";
const connection = { creatorId: "creator-a", accountId: "acc_A", applicationKey: "ZERO_FEE", applicationId: "c", environment: "test", publicToken: "rzp_test_pub", accessToken: "creator-token" };

let rpc: ReturnType<typeof vi.fn>;
let bookingRow: Record<string, unknown> | null;
const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.1" }, body: JSON.stringify(body) });

// A Thursday 10:00–13:00 IST service, 45 min + 15 min buffer.
const availability = {
  service: { id: serviceId, creator_id: "creator-a", duration_minutes: 45, buffer_minutes: 15, timezone: "Asia/Kolkata", min_notice_minutes: 0, max_advance_days: 365, status: "published", creator_is_pro: true },
  rules: [{ weekday: 4, start_minute: 600, end_minute: 780 }],
  busy: [] as { start: string; end: string }[],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("BOOKING_LINK_SECRET", "booking-link-secret-that-is-long-enough!!");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  availability.busy = [];
  bookingRow = { id: bookingId, creator_id: "creator-a", booking_reference: "BK-1A2B3C4D", amount_paise: 49900, currency: "INR", razorpay_order_id: "order_B", razorpay_account_id: "acc_A", booking_status: "pending_payment", payment_status: "created", refund_status: "none" };
  rpc = vi.fn(async (name: string) => {
    if (name === "get_service_availability_inputs") return { data: availability, error: null };
    if (name === "hold_event_ticket" || name === "hold_service_slot") {
      return { data: { booking_id: bookingId, booking_reference: "BK-1A2B3C4D", creator_id: "creator-a", amount_paise: 49900, currency: "INR", razorpay_order_id: null, should_create_provider_order: true, title: "Watercolour basics", storefront_name: "Aanya" }, error: null };
    }
    if (name === "record_booking_payment") return { data: { result: "confirmed", status: "confirmed", meeting_setup_status: "not_required" }, error: null };
    if (name === "claim_booking_notifications") return { data: [], error: null };
    return { data: true, error: null };
  });
  const builder = { select: vi.fn(() => builder), eq: vi.fn(() => builder), maybeSingle: vi.fn(async () => ({ data: bookingRow, error: null })) };
  mocks.createSupabaseAdminClient.mockReturnValue({ rpc, from: vi.fn(() => builder) });
  mocks.checkFreeProductRateLimit.mockResolvedValue(true);
  mocks.getRazorpayCheckoutConnection.mockResolvedValue(connection);
  mocks.getGoogleCalendarAccess.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET slots", () => {
  it("returns slots in the service's grid and removes Google busy times", async () => {
    mocks.getGoogleCalendarAccess.mockResolvedValue({ accessToken: "g", calendarId: "primary" });
    mocks.queryGoogleBusy.mockResolvedValue([{ start: "2026-12-10T05:45:00Z", end: "2026-12-10T06:00:00Z" }]);
    const response = await slots(new Request(`https://x.test/api/events/services/${serviceId}/slots?date=2026-12-10`), { params: Promise.resolve({ serviceId }) });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ timezone: "Asia/Kolkata", calendarChecked: true, slots: ["2026-12-10T04:30:00.000Z", "2026-12-10T06:30:00.000Z"] });
  });

  it("offers no slots when a connected Google Calendar can't be checked", async () => {
    mocks.getGoogleCalendarAccess.mockResolvedValue({ accessToken: "g", calendarId: "primary" });
    mocks.queryGoogleBusy.mockRejectedValue(new Error("timeout"));
    const response = await slots(new Request(`https://x.test/api/events/services/${serviceId}/slots?date=2026-12-10`), { params: Promise.resolve({ serviceId }) });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("calendar_unavailable");
  });
});

describe("POST /api/events/book", () => {
  const eventBody = { kind: "event", id: eventId, customerName: "Priya", customerEmail: "priya@example.com", checkoutToken: token };

  it("holds a seat and creates the Razorpay order on the creator's account", async () => {
    mocks.razorpayApiRequest.mockResolvedValue({ id: "order_NEW", amount: 49900, currency: "INR", receipt: bookingId });
    const response = await book(post("https://x.test/api/events/book", { ...eventBody, amountPaise: 1 }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ bookingId, razorpayOrderId: "order_NEW", amountPaise: 49900, publicKey: "rzp_test_pub" });
    const [accessToken, path, init] = mocks.razorpayApiRequest.mock.calls[0];
    expect([accessToken, path]).toEqual(["creator-token", "/v1/orders"]);
    expect(JSON.parse(init.body)).toMatchObject({ amount: 49900, receipt: bookingId, notes: { cloverloop_type: "event_ticket" } });
    const holdArgs = rpc.mock.calls.find(([name]) => name === "hold_event_ticket")![1];
    const checkoutHash = createHash("sha256").update(token).digest("hex");
    const access = createHmac("sha256", "booking-link-secret-that-is-long-enough!!").update(`booking-access:${checkoutHash}`).digest("base64url");
    expect(holdArgs).toMatchObject({ p_checkout_token_hash: checkoutHash, p_access_token_hash: createHash("sha256").update(access).digest("hex") });
  });

  it.each([
    ["BKFUL", 409, "sold_out"],
    ["BKCLS", 409, "registration_closed"],
    ["BKDUP", 409, "already_booked"],
  ])("maps %s to a clear error", async (code, status, expected) => {
    rpc.mockImplementationOnce(async () => ({ data: null, error: { code, message: code } }));
    const response = await book(post("https://x.test/api/events/book", eventBody));
    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(expected);
    expect(mocks.razorpayApiRequest).not.toHaveBeenCalled();
  });

  it("revalidates a one-to-one slot (including Google) before holding it", async () => {
    mocks.getGoogleCalendarAccess.mockResolvedValue({ accessToken: "g", calendarId: "primary" });
    mocks.queryGoogleBusy.mockResolvedValue([{ start: "2026-12-10T04:00:00Z", end: "2026-12-10T05:00:00Z" }]);
    const response = await book(post("https://x.test/api/events/book", { ...eventBody, kind: "service", id: serviceId, startsAt: "2026-12-10T04:30:00.000Z" }));
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("slot_unavailable");
    expect(rpc.mock.calls.some(([name]) => name === "hold_service_slot")).toBe(false);
  });

  it("holds a free one-to-one slot", async () => {
    mocks.razorpayApiRequest.mockResolvedValue({ id: "order_S", amount: 49900, currency: "INR", receipt: bookingId });
    const response = await book(post("https://x.test/api/events/book", { ...eventBody, kind: "service", id: serviceId, startsAt: "2026-12-10T05:30:00.000Z" }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("hold_service_slot", expect.objectContaining({ p_service_id: serviceId, p_starts_at: "2026-12-10T05:30:00.000Z" }));
  });

  it("rejects invalid details before touching the database", async () => {
    expect((await book(post("https://x.test/api/events/book", { ...eventBody, customerEmail: "nope" }))).status).toBe(400);
    expect((await book(post("https://x.test/api/events/book", { ...eventBody, customerName: " " }))).status).toBe(400);
    expect((await book(post("https://x.test/api/events/book", { ...eventBody, kind: "gift" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/events/bookings/confirm", () => {
  const body = { bookingId, checkoutToken: token, razorpayPaymentId: "pay_B" };

  it("confirms only after Razorpay reports the payment captured", async () => {
    mocks.razorpayApiRequest.mockImplementation(async (_t: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_B", amount: 49900, currency: "INR", receipt: bookingId }
      : { id: "pay_B", order_id: "order_B", amount: 49900, currency: "INR", status: "captured", captured: true });
    const response = await confirm(post("https://x.test/api/events/bookings/confirm", body));
    expect(await response.json()).toEqual({ status: "confirmed", bookingReference: "BK-1A2B3C4D" });
    expect(rpc).toHaveBeenCalledWith("record_booking_payment", expect.objectContaining({ p_booking_id: bookingId, p_payment_id: "pay_B" }));
  });

  it("does not confirm a failed or authorised-only payment", async () => {
    mocks.razorpayApiRequest.mockImplementation(async (_t: string, path: string) => path.startsWith("/v1/orders")
      ? { id: "order_B", amount: 49900, currency: "INR", receipt: bookingId }
      : { id: "pay_B", order_id: "order_B", amount: 49900, currency: "INR", status: "failed", captured: false });
    const response = await confirm(post("https://x.test/api/events/bookings/confirm", body));
    expect((await response.json()).status).toBe("pending");
    expect(rpc.mock.calls.some(([name]) => name === "record_booking_payment")).toBe(false);
  });

  it("requires the buyer's checkout token", async () => {
    bookingRow = null;
    expect((await confirm(post("https://x.test/api/events/bookings/confirm", body))).status).toBe(404);
  });
});

describe("POST /api/events/bookings/manage", () => {
  const access = createHmac("sha256", "booking-link-secret-that-is-long-enough!!").update("booking-access:abc").digest("base64url");
  const customerBooking = { booking_id: bookingId, booking_reference: "BK-1A2B3C4D", booking_type: "service", booking_status: "confirmed", service_id: serviceId, timezone: "Asia/Kolkata", meeting_url: null };

  it("shows the booking for a valid link without exposing internal IDs", async () => {
    rpc.mockImplementation(async (name: string) => name === "get_booking_for_customer" ? { data: customerBooking, error: null } : { data: [], error: null });
    const response = await manage(post("https://x.test/api/events/bookings/manage", { reference: "BK-1A2B3C4D", token: access, action: "view" }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.booking).not.toHaveProperty("booking_id");
    expect(rpc).toHaveBeenCalledWith("get_booking_for_customer", { p_reference: "BK-1A2B3C4D", p_access_token_hash: createHash("sha256").update(access).digest("hex") });
  });

  it("refuses an unknown link", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const response = await manage(post("https://x.test/api/events/bookings/manage", { reference: "BK-1A2B3C4D", token: access, action: "cancel" }));
    expect(response.status).toBe(404);
  });

  it("explains when the cancellation window has closed", async () => {
    rpc.mockImplementation(async (name: string) => name === "get_booking_for_customer"
      ? { data: customerBooking, error: null }
      : name === "cancel_event_booking" ? { data: null, error: { code: "BKCUT", message: "cancellation_window_closed" } } : { data: [], error: null });
    const response = await manage(post("https://x.test/api/events/bookings/manage", { reference: "BK-1A2B3C4D", token: access, action: "cancel" }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/cancellation window has closed/);
  });
});
