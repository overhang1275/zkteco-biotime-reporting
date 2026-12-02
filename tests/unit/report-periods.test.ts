import { describe, expect, it } from "vitest";
import { getReportPeriod } from "../../src/features/reports/periods";

describe("report period presets", () => {
  it("uses Sunday-start weeks and the first or second half of the civil month", () => {
    expect(getReportPeriod("current-week", "2026-11-27")).toEqual({ from: "2026-11-22", to: "2026-11-28" });
    expect(getReportPeriod("previous-week", "2026-11-27")).toEqual({ from: "2026-11-15", to: "2026-11-21" });
    expect(getReportPeriod("current-fortnight", "2026-11-27")).toEqual({ from: "2026-11-16", to: "2026-11-30" });
    expect(getReportPeriod("previous-fortnight", "2026-11-27")).toEqual({ from: "2026-11-01", to: "2026-11-15" });
  });

  it("handles month boundaries, leap years, and rejects an invalid civil date", () => {
    expect(getReportPeriod("current-month", "2024-02-29")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    expect(getReportPeriod("previous-month", "2024-03-01")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    expect(() => getReportPeriod("current-week", "2024-02-30")).toThrow();
  });
});
