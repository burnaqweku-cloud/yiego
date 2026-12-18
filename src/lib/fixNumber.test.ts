import { describe, expect, it } from "vitest";
import { agentFixKind, cleanNumber, fixErrorText, isWrongNumber, numberReady } from "./fixNumber";

const held = { status: "failed_needs_review", admin_resolution_status: "wrong_network" };

describe("fixNumber", () => {
  it("only a wrong-network hold counts", () => {
    expect(isWrongNumber(held)).toBe(true);
    expect(isWrongNumber({ status: "failed_needs_review", admin_resolution_status: "processing" })).toBe(false);
    expect(isWrongNumber({ status: "processing", admin_resolution_status: "wrong_network" })).toBe(false);
    expect(isWrongNumber({ status: "delivered", admin_resolution_status: null })).toBe(false);
  });

  it("the agent gets the box only on their own buy", () => {
    expect(agentFixKind({ ...held, user_id: "me" }, "me")).toBe("own");
    expect(agentFixKind({ ...held, user_id: "customer" }, "me")).toBe("customer");
    expect(agentFixKind({ ...held, user_id: null }, "me")).toBe("customer");
    expect(agentFixKind({ ...held }, "me")).toBe("customer");
    expect(agentFixKind({ ...held, user_id: "me" }, null)).toBe("customer");
    expect(agentFixKind({ status: "delivered", admin_resolution_status: null, user_id: "me" }, "me")).toBeNull();
  });

  it("cleans what is typed", () => {
    expect(cleanNumber("024 324 3341")).toBe("0243243341");
    expect(cleanNumber("+233243243341")).toBe("0243243341");
    expect(cleanNumber("02432433419999")).toBe("0243243341");
    expect(numberReady("0243243341")).toBe(true);
    expect(numberReady("243243341")).toBe(false);
    expect(numberReady("024324334")).toBe(false);
  });

  it("explains refusals in plain words", () => {
    expect(fixErrorText("still_wrong_network")).toMatch(/first three digits/);
    expect(fixErrorText("ERROR: not_allowed")).toMatch(/couldn't confirm/);
    expect(fixErrorText("something else")).toMatch(/try again/);
    expect(fixErrorText(null)).toMatch(/try again/);
  });
});
