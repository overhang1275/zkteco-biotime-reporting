import { describe, expect, it } from "vitest";
import { parseAttendancePeriod, parseCivilDate, sundayWeekNumber } from "../../src/server/biotime/dates";

describe("BioTime civil dates", () => {
  it("accepts calendar-valid ISO dates and rejects normalized or impossible dates", () => {
    expect(parseCivilDate("2024-02-29")).toBe("2024-02-29");
    expect(() => parseCivilDate("2023-02-29")).toThrow();
    expect(() => parseCivilDate("2024-2-09")).toThrow();
  });

  it("keeps inclusive dates and validates a supported IANA timezone", () => {
    expect(parseAttendancePeriod({ from: "2024-03-10", to: "2024-03-10", timezone: "America/Mexico_City" })).toEqual({
      from: "2024-03-10",
      to: "2024-03-10",
      timezone: "America/Mexico_City",
    });
    expect(() => parseAttendancePeriod({ from: "2024-03-11", to: "2024-03-10", timezone: "UTC" })).toThrow();
    expect(() => parseAttendancePeriod({ from: "2024-03-01", to: "2024-04-01", timezone: "UTC" })).toThrow();
    expect(() => parseAttendancePeriod({ from: "2024-03-10", to: "2024-03-10", timezone: "not-a-zone" })).toThrow();
  });

  it("preserves the legacy Sunday-start week number for the report end date", () => {
    expect(sundayWeekNumber("2024-01-06")).toBe("1");
    expect(sundayWeekNumber("2024-01-07")).toBe("2");
    expect(sundayWeekNumber("2024-12-31")).toBe("53");
  });
});
