import { describe, expect, it } from "vitest";
import { DS_LABEL, isDataSika, type QueueOrder } from "./mtn-verification-admin";
const order = { supplier: "datasika", ds_can_order_now: false, ds_status: null, ds_check_state: null } as QueueOrder;
describe("DataSika verification decisions", () => {
  it("identifies DataSika separately from DBH and unknown suppliers", () => {
    expect(isDataSika(order)).toBe(true);
    expect(isDataSika({ ...order, supplier: "databundleshub" })).toBe(false);
    expect(isDataSika({ ...order, supplier: null })).toBe(false);
  });
  it("can_order_now wins over every other field", () => {
    expect(DS_LABEL({ ...order, ds_can_order_now: true, ds_status: "not_eligible", ds_check_state: "still_checking" })).toEqual({ text: "Ready · sending", tone: "good" });
  });
  it("still checking is not a final no", () => {
    expect(DS_LABEL({ ...order, ds_status: "not_eligible", ds_check_state: "still_checking" })).toEqual({ text: "Being checked", tone: "warn" });
  });
  it.each([["not_eligible", "Not eligible yet", "muted"], ["check_expired", "Check timed out", "muted"], ["unable_to_verify", "Couldn't check", "warn"], [null, "Not checked yet", "muted"]])("labels %s", (status, text, tone) => {
    expect(DS_LABEL({ ...order, ds_status: status })).toEqual({ text, tone });
  });
});