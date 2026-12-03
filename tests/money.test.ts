import { describe, expect, it } from "vitest";
import { formatRupeesCeilingFromPaise } from "@/lib/money";

describe("formatRupeesCeilingFromPaise", () => {
  it("rounds positive paise up to the next whole rupee", () => {
    expect(formatRupeesCeilingFromPaise(BigInt("123456789"))).toBe("₹12,34,568");
    expect(formatRupeesCeilingFromPaise(BigInt("100"))).toBe("₹1");
    expect(formatRupeesCeilingFromPaise(BigInt("101"))).toBe("₹2");
  });

  it("uses the same rule for numeric admin totals", () => {
    expect(formatRupeesCeilingFromPaise(123456789)).toBe("₹12,34,568");
  });
});
