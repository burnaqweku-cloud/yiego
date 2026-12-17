import { describe, expect, it } from "vitest";
import { psBusy, psLine, sendResultText, topupAmount } from "./paystackPayouts";

describe("Paystack payouts on the Payments page", () => {
  it("locks the buttons only while Paystack has it", () => {
    for (const s of ["sending", "pending", "otp"]) expect(psBusy(s)).toBe(true);
    for (const s of [null, undefined, "held", "failed", "reversed", "success"]) expect(psBusy(s)).toBe(false);
  });

  it("words each state, with the right next step", () => {
    expect(psLine(null)).toBeNull();
    expect(psLine("success")).toBeNull();
    expect(psLine("pending")).toEqual({ tone: "info", text: "Paystack is sending it. It shows Paid when Paystack confirms.", action: "check" });
    expect(psLine("otp")?.action).toBe("check");
    expect(psLine("held", "Above the auto-pay limit of GH₵200.00.")).toEqual({ tone: "warn", text: "Auto-pay left this one for you: Above the auto-pay limit of GH₵200.00.", action: null });
    expect(psLine("failed", "Invalid MoMo account")).toEqual({ tone: "bad", text: "Paystack couldn't pay it: Invalid MoMo account.", action: "retry" });
    expect(psLine("failed", "")).toEqual({ tone: "bad", text: "Paystack couldn't pay it.", action: "retry" });
    expect(psLine("reversed")?.text).toBe("Paystack sent it back. The money is back in the Paystack balance.");
  });

  it("says what happened after Send", () => {
    expect(sendResultText({ ok: true, state: "success" })).toEqual({ good: true, text: "Paid. The agent has been emailed." });
    expect(sendResultText({ ok: true, state: "pending" }).good).toBe(true);
    expect(sendResultText({ ok: false, error: "Paystack balance is GH₵5.00. Top up first." })).toEqual({ good: false, text: "Paystack balance is GH₵5.00. Top up first." });
    expect(sendResultText({ ok: false, state: "otp" }).good).toBe(false);
    expect(sendResultText(null).good).toBe(false);
  });

  it("reads a top-up amount", () => {
    expect(topupAmount("400")).toEqual({ amount: 400, problem: null });
    expect(topupAmount(" 1,250.50 ")).toEqual({ amount: 1250.5, problem: null });
    expect(topupAmount("").problem).toBe("Enter the amount you topped up.");
    expect(topupAmount("abc").problem).toBe("Enter the amount as a number, like 400.");
    expect(topupAmount("0").problem).toBe("Enter the amount as a number, like 400.");
    expect(topupAmount("10.555").problem).toBe("Use at most 2 decimal places.");
  });
});
