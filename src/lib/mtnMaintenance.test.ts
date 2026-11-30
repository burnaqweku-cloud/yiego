import { describe, expect, it } from "vitest";
import { mtnMaintenanceEnabled, showMtnMaintenance } from "./mtnMaintenance";

describe("MTN maintenance notice switch", () => {
  it("stays on for older servers and unclear decorative reads", () => {
    expect(mtnMaintenanceEnabled(undefined)).toBe(true);
    expect(mtnMaintenanceEnabled(null)).toBe(true);
    expect(mtnMaintenanceEnabled({})).toBe(true);
    expect(mtnMaintenanceEnabled("false")).toBe(true);
  });

  it("turns off only on an explicit false", () => {
    expect(mtnMaintenanceEnabled(false)).toBe(false);
    expect(mtnMaintenanceEnabled({ enabled: false })).toBe(false);
    expect(mtnMaintenanceEnabled(true)).toBe(true);
    expect(mtnMaintenanceEnabled({ enabled: true })).toBe(true);
  });

  it("shows only while MTN is paused and the special notice is on", () => {
    expect(showMtnMaintenance(true, true)).toBe(true);
    expect(showMtnMaintenance(true, false)).toBe(false);
    expect(showMtnMaintenance(false, true)).toBe(false);
    expect(showMtnMaintenance(false, false)).toBe(false);
  });
});
