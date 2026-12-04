import { describe, expect, it } from "vitest";
import { dayMode, ghanaToday, isSingleDay, resolveDayMode, singleDay } from "./dayFilter";

/* "Pick a day" sits beside the start/end filter without replacing it: a single day is the
   same { from, to } pair with both ends equal, so every query keeps taking two dates. */
describe("one day vs a run of days", () => {
  it("reads a range whose two ends are the same date as one day", () => {
    expect(isSingleDay("2026-12-04", "2026-12-04")).toBe(true);
    expect(isSingleDay("2026-12-01", "2026-12-04")).toBe(false);
    expect(isSingleDay("", "")).toBe(false);
    expect(isSingleDay("2026-12-04", "")).toBe(false);
  });

  it("shows the single-day control only when both ends are the same date", () => {
    expect(dayMode("2026-12-04", "2026-12-04")).toBe("day");
    expect(dayMode("2026-12-01", "2026-12-04")).toBe("range");
    expect(dayMode("", "")).toBe("range");
  });

  it("keeps an explicit choice in the address over what the dates say", () => {
    // Picking "Date range" while both ends match must not snap back to the single-day control.
    expect(resolveDayMode("range", "2026-12-04", "2026-12-04")).toBe("range");
    expect(resolveDayMode("day", "2026-12-01", "2026-12-04")).toBe("day");
    expect(resolveDayMode(null, "2026-12-01", "2026-12-04")).toBe("range");
    expect(resolveDayMode(null, "2026-12-04", "2026-12-04")).toBe("day");
    expect(resolveDayMode("nonsense", "2026-12-04", "2026-12-04")).toBe("day");
  });

  it("writes one day as the same pair of dates every filter already reads", () => {
    expect(singleDay("2026-12-04")).toEqual({ from: "2026-12-04", to: "2026-12-04" });
  });

  it("names today in Ghana, not the device's day", () => {
    expect(ghanaToday(new Date("2026-12-04T00:30:00Z"))).toBe("2026-12-04");
    expect(ghanaToday(new Date("2026-12-03T23:30:00Z"))).toBe("2026-12-03");
  });
});
