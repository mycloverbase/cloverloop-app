import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  CHEER_INVALID_MESSAGE,
  CHEER_MAX_MESSAGE,
  CHEER_MIN_MESSAGE,
  cleanCheerText,
  parseCheerAmount,
} from "@/lib/cheers/amount";
import { giftDateRange, giftFiltersQuery, giftSenderLabel, parseGiftFilters, parseGiftsView } from "@/lib/cheers/dashboard";
import { getCheerConfirmationEmail } from "@/lib/cheers/server";

describe("cheer amounts", () => {
  it("uses the exact message for amounts below ₹50", () => {
    expect(CHEER_MIN_MESSAGE).toBe("Come on, your favourite creator deserves at least ₹50! 😭");
    for (const input of ["49", "49.99", "1", "0.5"]) {
      expect(parseCheerAmount(input)).toEqual({ ok: false, reason: "below_minimum", message: CHEER_MIN_MESSAGE });
    }
  });

  it("accepts ₹50 and above, in rupees with up to two decimals", () => {
    expect(parseCheerAmount("50")).toEqual({ ok: true, paise: 5000 });
    expect(parseCheerAmount(" 150.5 ")).toEqual({ ok: true, paise: 15050 });
    expect(parseCheerAmount("1,000")).toEqual({ ok: true, paise: 100000 });
    expect(parseCheerAmount("100000")).toEqual({ ok: true, paise: 10000000 });
  });

  it("rejects zero, negatives, invalid decimals and non-numbers", () => {
    for (const input of ["0", "0.00", "-100", "50.555", "1e3", "50.", ".5", "abc", "", "₹100"]) {
      const result = parseCheerAmount(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toBe(CHEER_INVALID_MESSAGE);
    }
  });

  it("caps amounts at ₹1,00,000", () => {
    expect(parseCheerAmount("100000.01")).toEqual({ ok: false, reason: "above_maximum", message: CHEER_MAX_MESSAGE });
  });

  it("cleans names and messages", () => {
    expect(cleanCheerText("  Priya\u0000  S  ", 80)).toBe("Priya S");
    expect(cleanCheerText("Line one\n\n\n\nLine   two\u0007", 500, true)).toBe("Line one\n\nLine two");
    expect(cleanCheerText("   ", 80)).toBeNull();
    expect(cleanCheerText(42, 80)).toBeNull();
    expect(cleanCheerText("x".repeat(90), 80)).toHaveLength(80);
  });
});

describe("gift history", () => {
  it("parses filters and keeps them in pagination links", () => {
    const filters = parseGiftFilters({ status: "all", from: "2026-11-01", to: "2026-02-31", page: "2" });
    expect(filters).toEqual({ status: "all", from: "2026-11-01", to: null, page: 2 });
    expect(giftFiltersQuery(filters, { page: 3 })).toBe("?status=all&from=2026-11-01&page=3");
    expect(parseGiftFilters({}).status).toBe("paid");
    expect(giftDateRange({ from: "2026-11-01", to: "2026-11-30" })).toEqual({
      from: "2026-10-31T18:30:00.000Z",
      to: "2026-11-30T18:30:00.000Z",
    });
  });

  it("never shows a name or email for anonymous gifts", () => {
    const view = parseGiftsView({
      summary: { paid_count: 2, gross_paise: 25000, commission_paise: 0, checkout_count: 3 },
      total: 2,
      gifts: [
        { id: "g1", created_at: "2026-11-01T00:00:00Z", amount_paise: 5000, is_anonymous: true, sender: "Leaked", sender_email: "leak@example.com", status: "paid" },
        { id: "g2", created_at: "2026-11-02T00:00:00Z", amount_paise: 20000, is_anonymous: false, sender: "Priya", status: "paid" },
      ],
    });
    expect(view.gifts[0]).toMatchObject({ sender: null, senderEmail: null, isAnonymous: true });
    expect(giftSenderLabel(view.gifts[0])).toBe("Anonymous");
    expect(giftSenderLabel(view.gifts[1])).toBe("Priya");
    expect(view.summary).toEqual({ paidCount: 2, grossPaise: 25000, commissionPaise: 0, checkoutCount: 3 });
  });
});

describe("sender confirmation email", () => {
  it("thanks the sender, escapes their message and explains anonymity", () => {
    const email = getCheerConfirmationEmail({
      cheer_id: "c1",
      sender_email: "s@example.com",
      sender_name: null,
      is_anonymous: true,
      amount_paise: 15000,
      currency: "INR",
      message: "<script>alert(1)</script>",
      storefront_name: "Aanya Mehra",
      storefront_username: "aanya",
    });
    expect(email.subject).toBe("Your ₹150.00 cheer for Aanya Mehra was received ✨");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).not.toContain("<script>");
    expect(email.text).toContain("Anonymous");
    expect(email.text).toContain("/aanya");
  });
});
