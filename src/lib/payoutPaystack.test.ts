import { describe, expect, it } from "vitest";
import { autoHoldReason, failureText, feeFrom, momoBank, namesMatch, pesewas, transferState } from "../../supabase/functions/agent-payout-paystack/rules";

describe("Paystack payouts: rules", () => {
  it("maps our networks to Paystack's MoMo codes", () => {
    expect(momoBank("mtn")).toBe("MTN");
    expect(momoBank("telecel")).toBe("VOD");
    expect(momoBank("at")).toBe("ATL");
    expect(momoBank(null)).toBeNull();
    expect(momoBank("vodafone")).toBeNull();
  });

  it("sends whole pesewas", () => {
    expect(pesewas(20)).toBe(2000);
    expect(pesewas(29.49)).toBe(2949);
    expect(pesewas(0.1 + 0.2)).toBe(30);
  });

  it("never reads an unknown status as paid or failed", () => {
    expect(transferState("success")).toBe("success");
    expect(transferState("reversed")).toBe("reversed");
    for (const s of ["failed", "abandoned", "blocked", "rejected"]) expect(transferState(s)).toBe("failed");
    expect(transferState("otp")).toBe("otp");
    for (const s of ["pending", "received", "processing", "queued", "", null, "something new"]) expect(transferState(s)).toBe("pending");
  });

  it("reads Paystack's charge only when it gives one", () => {
    expect(feeFrom({ fee_charged: 100 })).toBe(1);
    expect(feeFrom({ fee_charged: 0 })).toBe(0);
    expect(feeFrom({})).toBeNull();
    expect(feeFrom(null)).toBeNull();
    expect(feeFrom({ fee_charged: "abc" })).toBeNull();
  });

  it("matches names in any order and case, by a real word", () => {
    expect(namesMatch("KWAME ASANTE MENSAH", "Mensah Kwame")).toBe(true);
    expect(namesMatch("ROXANA OSEI", "roxana")).toBe(true);
    expect(namesMatch("JUDE ANTWI YEBOAH", "Ishmael Amuzu")).toBe(false);
    expect(namesMatch("JUDE A YEBOAH", "A")).toBeNull(); // nothing of 3+ letters to compare
    expect(namesMatch("JUDE YEBOAH", "")).toBeNull();
    expect(namesMatch(null, "Jude")).toBe(false);
  });

  const ok = { network: "mtn", net: 20, maxAuto: 200, numberChangedRecently: false, resolvedName: "AMA SERWAA BOATENG", givenName: "Ama Boateng", balance: 400 };
  it("lets a clean withdrawal through", () => {
    expect(autoHoldReason(ok)).toBeNull();
  });
  it("holds anything it should, first problem first", () => {
    expect(autoHoldReason({ ...ok, network: null })).toBe("No MoMo network chosen.");
    expect(autoHoldReason({ ...ok, net: 250 })).toBe("Above the auto-pay limit of GH₵200.00.");
    expect(autoHoldReason({ ...ok, numberChangedRecently: true })).toBe("Payout number was changed in the last 24 hours.");
    expect(autoHoldReason({ ...ok, resolvedName: null })).toBe("Paystack could not find this MoMo number on that network.");
    expect(autoHoldReason({ ...ok, givenName: null })).toContain("No name on the withdrawal");
    expect(autoHoldReason({ ...ok, givenName: "Kofi Mensah" })).toBe("Name on the MoMo is AMA SERWAA BOATENG, the agent gave Kofi Mensah.");
    expect(autoHoldReason({ ...ok, balance: null })).toBe("Could not read the Paystack balance.");
    expect(autoHoldReason({ ...ok, balance: 20.5 })).toBe("Paystack balance is GH₵20.50. Top up to pay it.");
    expect(autoHoldReason({ ...ok, balance: 21 })).toBeNull(); // amount + GH₵1 charge
    expect(autoHoldReason({ ...ok, net: 200 })).toBeNull(); // the limit itself is allowed
  });

  it("finds Paystack's words for a failure", () => {
    expect(failureText({ failures: [{ message: "Invalid MoMo account" }] })).toBe("Invalid MoMo account");
    expect(failureText({ gateway_response: "Recipient wallet not found" })).toBe("Recipient wallet not found");
    expect(failureText({ failures: null, gateway_response: "" })).toBeNull();
    expect(failureText(null)).toBeNull();
  });
});

import { normalMomo, sendProblem } from "../../supabase/functions/agent-payout-paystack/rules";
describe("Send money: server checks", () => {
  it("reads MoMo numbers the ways people type them", () => {
    expect(normalMomo("0241234567")).toBe("0241234567");
    expect(normalMomo("+233 24 123 4567")).toBe("0241234567");
    expect(normalMomo("241234567")).toBe("0241234567");
    expect(normalMomo("0612345678")).toBeNull();
    expect(normalMomo("02412")).toBeNull();
  });
  const ok = { number: "0241234567", network: "mtn", amount: 50, purpose: "to_bank2", supplier: null, note: "" };
  it("accepts a clean send", () => expect(sendProblem(ok)).toBeNull());
  it("refuses what it should", () => {
    expect(sendProblem({ ...ok, number: null })).toBe("Type a 10-digit MoMo number.");
    expect(sendProblem({ ...ok, network: "vodafone" })).toBe("Choose the network of the MoMo number.");
    expect(sendProblem({ ...ok, amount: 0 })).toBe("Type the amount, like 50 or 50.50.");
    expect(sendProblem({ ...ok, amount: 10.555 })).toBe("Type the amount, like 50 or 50.50.");
    expect(sendProblem({ ...ok, amount: 50.5 })).toBeNull();
    expect(sendProblem({ ...ok, purpose: "gift" })).toBe("Choose what the money is for.");
    expect(sendProblem({ ...ok, purpose: "supplier_topup" })).toBe("Choose the supplier.");
    expect(sendProblem({ ...ok, purpose: "supplier_topup", supplier: "datasika" })).toBeNull();
    expect(sendProblem({ ...ok, purpose: "expense", note: "ab" })).toBe("Add a short note saying what it was for.");
    expect(sendProblem({ ...ok, purpose: "owner_withdrawal", note: "lunch money" })).toBeNull();
  });
});
