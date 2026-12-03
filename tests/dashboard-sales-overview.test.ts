import { describe, expect, it } from "vitest";
import {
  formatSalesOverview,
  parseSalesOverviewPeriod,
} from "@/lib/dashboard/sales-overview";

describe("parseSalesOverviewPeriod", () => {
  it("defaults to the last 28 days and accepts lifetime", () => {
    expect(parseSalesOverviewPeriod(undefined)).toBe("last_28_days");
    expect(parseSalesOverviewPeriod("lifetime")).toBe("lifetime");
  });

  it("uses the first value and defaults invalid periods", () => {
    expect(parseSalesOverviewPeriod(["lifetime", "last_28_days"])).toBe("lifetime");
    expect(parseSalesOverviewPeriod("invalid")).toBe("last_28_days");
  });
});

describe("formatSalesOverview", () => {
  it("rounds revenue up to whole rupees and formats transaction counts using Indian grouping", () => {
    expect(formatSalesOverview([{
      gross_sales_paise: "123456789",
      sale_count: "1234567",
    }])).toEqual({
      revenue: "₹12,34,568",
      sales: "12,34,567",
    });
  });

  it("rounds even one paise up to one rupee", () => {
    expect(formatSalesOverview([{
      gross_sales_paise: "1",
      sale_count: "1",
    }])?.revenue).toBe("₹1");
  });

  it("formats an empty sales summary as zero", () => {
    expect(formatSalesOverview([{
      gross_sales_paise: "0",
      sale_count: "0",
    }])).toEqual({
      revenue: "₹0",
      sales: "0",
    });
  });

  it("rejects malformed or incomplete aggregate results", () => {
    expect(formatSalesOverview([])).toBeNull();
    expect(formatSalesOverview([{
      gross_sales_paise: "1.5",
      sale_count: "1",
    }])).toBeNull();
  });
});
