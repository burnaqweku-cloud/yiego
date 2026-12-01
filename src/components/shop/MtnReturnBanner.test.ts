import { describe, expect, it } from "vitest";
import { MTN_RETURN_BANNER_END_AT, shouldShowMtnReturn } from "./MtnReturnBanner";

describe("MTN return banner availability", () => {
  it("shows only after the live catalogue confirms MTN is buyable", () => {
    expect(shouldShowMtnReturn(false, Date.parse("2026-12-01T01:00:00Z"), false)).toBe(true);
    expect(shouldShowMtnReturn(null, Date.parse("2026-12-01T01:00:00Z"), false)).toBe(false);
    expect(shouldShowMtnReturn(true, Date.parse("2026-12-01T01:00:00Z"), false)).toBe(false);
  });

  it("stops at 8:00 a.m. Ghana time on 4 December 2026", () => {
    expect(shouldShowMtnReturn(false, MTN_RETURN_BANNER_END_AT - 1, false)).toBe(true);
    expect(shouldShowMtnReturn(false, MTN_RETURN_BANNER_END_AT, false)).toBe(false);
  });

  it("stays hidden after the visitor dismisses it", () => {
    expect(shouldShowMtnReturn(false, Date.parse("2026-12-01T01:00:00Z"), true)).toBe(false);
  });
});
