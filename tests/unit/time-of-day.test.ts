import { describe, expect, it } from "vitest";
import { minuteOfDayToTime, timeToMinuteOfDay } from "../../src/lib/time-of-day";

describe("time-of-day display", () => {
  it.each([[300, "05:00"], [453, "07:33"], [480, "08:00"], [1110, "18:30"], [1440, "24:00"]])(
    "formats %i minutes as %s",
    (minute, expected) => expect(minuteOfDayToTime(minute)).toBe(expected),
  );

  it("parses 24-hour times and accepts midnight as 24:00 only for an exclusive end", () => {
    expect(timeToMinuteOfDay("08:01")).toBe(481);
    expect(timeToMinuteOfDay("24:00")).toBeNull();
    expect(timeToMinuteOfDay("24:00", true)).toBe(1440);
  });

  it.each(["8:00", "24:01", "25:00", "12:60", "invalid"])("rejects invalid time %s", (value) => {
    expect(timeToMinuteOfDay(value)).toBeNull();
  });
});
