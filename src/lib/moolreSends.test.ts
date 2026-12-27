import { describe, expect, it } from "vitest";
import { moolreAmountWithin, moolreErrorText, moolrePayoutLine, moolrePurposeLabel, moolreSendFee, moolreSendProblem, moolreStateOf, namesMatch, payoutKeep, refundLines, refundProblemText } from "./moolreSends";

describe("moolreSendFee", () => {
  it("is 1%, at least GH₵0.50 and at most GH₵5", () => {
    expect(moolreSendFee(10)).toBe(0.5);
    expect(moolreSendFee(43.28)).toBe(0.5);
    expect(moolreSendFee(86.81)).toBe(0.87);
    expect(moolreSendFee(1000)).toBe(5);
  });
});

describe("moolreAmountWithin (same answers as phase1.moolre_send_amount_within)", () => {
  it("sends what Moolre credited minus its charge to send", () => {
    expect(moolreAmountWithin(43.78)).toBe(43.28);
    expect(moolreAmountWithin(18.04)).toBe(17.54);
    expect(moolreAmountWithin(9.8)).toBe(9.3);
    expect(moolreAmountWithin(87.68)).toBe(86.81);
  });
  it("never sends more than the total with the charge", () => {
    for (let t = 0.51; t < 700; t += 0.37) {
      const total = Math.round(t * 100) / 100;
      const a = moolreAmountWithin(total);
      expect(a + moolreSendFee(a)).toBeLessThanOrEqual(total + 1e-9);
      expect(Math.round((a + 0.01) * 100) / 100 + moolreSendFee(a + 0.01)).toBeGreaterThan(total);
    }
  });
  it("is 0 when nothing fits", () => {
    expect(moolreAmountWithin(0.5)).toBe(0);
    expect(moolreAmountWithin(0)).toBe(0);
  });
});

describe("moolreSendProblem", () => {
  const ok = { number: "0241234567", network: "mtn", amount: "100", purpose: "supplier_topup" as const, supplier: "datasika", note: "" };
  it("accepts a full form", () => expect(moolreSendProblem(ok, 500)).toBeNull());
  it("asks for each missing part in form order", () => {
    expect(moolreSendProblem({ ...ok, number: "024123" }, 500)).toMatch(/10-digit/);
    expect(moolreSendProblem({ ...ok, network: null }, 500)).toMatch(/network/);
    expect(moolreSendProblem({ ...ok, amount: "0.5" }, 500)).toMatch(/smallest/);
    expect(moolreSendProblem({ ...ok, amount: "20001" }, null)).toMatch(/at most/);
    expect(moolreSendProblem({ ...ok, purpose: null }, 500)).toMatch(/for/);
    expect(moolreSendProblem({ ...ok, supplier: null }, 500)).toMatch(/supplier/);
    expect(moolreSendProblem({ ...ok, purpose: "expense", supplier: null }, 500)).toMatch(/note/);
  });
  it("counts Moolre's charge against the balance", () => {
    expect(moolreSendProblem({ ...ok, amount: "100" }, 101)).toBeNull();
    expect(moolreSendProblem({ ...ok, amount: "100" }, 100.5)).toMatch(/balance/);
  });
});

describe("words", () => {
  it("turns server codes into plain words", () => {
    expect(moolreErrorText("balance_low:12.4")).toContain("GH₵12.40");
    expect(moolreErrorText("amount_changed:43.28")).toContain("GH₵43.28");
    expect(moolreErrorText("not_refundable:order_delivered")).toMatch(/delivered/);
    expect(moolreErrorText("not_allowed")).toMatch(/master admin/);
    expect(moolreErrorText("duplicate_recent")).toMatch(/3 minutes/);
    expect(moolreErrorText("")).toMatch(/Nothing was sent/);
  });
  it("explains why an order can't be refunded", () => {
    expect(refundProblemText(null)).toBeNull();
    expect(refundProblemText("with_supplier")).toMatch(/supplier/);
    expect(refundProblemText("something_new")).toMatch(/can't/);
  });
  it("says Refunded for a paid refund", () => {
    expect(moolreStateOf("success", "refund").label).toBe("Refunded");
    expect(moolreStateOf("success", "supplier_topup").label).toBe("Paid");
    expect(moolreStateOf("unclear", "refund").tone).toBe("warn");
  });
});

describe("refundLines", () => {
  it("shows both Moolre charges as taken off when the customer pays them", () => {
    const lines = refundLines({ paid: 44.72, credited: 43.78, collection_charge: 0.94, amount: 43.28, fee: 0.5, customer_pays: true });
    expect(lines.map((l) => l.label)).toEqual(["They paid", "Moolre's charge when they paid", "Moolre's charge to send it", "They get"]);
    expect(lines[1].note).toBe("taken off");
    expect(lines[3]).toMatchObject({ amount: 43.28, strong: true });
  });
  it("says paid by us when we pay them", () => {
    const lines = refundLines({ paid: 44.72, credited: 43.78, collection_charge: 0.94, amount: 44.72, fee: 0.5, customer_pays: false });
    expect(lines[2].note).toBe("paid by us");
  });
});

describe("agent payouts from Moolre", () => {
  it("keeps the GH₵1 fee minus Moolre's charge (owner, 27 Dec 2026)", () => {
    expect(payoutKeep(1, 49)).toBe(0.5);
    expect(payoutKeep(1, 99)).toBe(0.01);
    expect(payoutKeep(1, 100)).toBe(0);
    expect(payoutKeep(1, 199)).toBe(-0.99);
  });
  it("matches names like Paystack's auto-pay rule", () => {
    expect(namesMatch("FREDERICK ASANTE", "Asante Frederick")).toBe(true);
    expect(namesMatch("KWAME A MENSAH", "Ama Serwaa")).toBe(false);
    expect(namesMatch("KWAME MENSAH", "")).toBeNull();
  });
  it("words the line under a withdrawal Moolre has", () => {
    expect(moolrePayoutLine("sending")?.text).toMatch(/Moolre is sending/);
    expect(moolrePayoutLine("held", "Above the auto-pay limit of GH₵200.00.")?.text).toBe("Auto-pay left this one for you: Above the auto-pay limit of GH₵200.00.");
    expect(moolrePayoutLine("failed", "Invalid account")?.text).toMatch(/Nothing left the Moolre balance/);
    expect(moolrePayoutLine("success")).toBeNull();
  });
  it("names what a send was for", () => {
    expect(moolrePurposeLabel("agent_payout")).toBe("Agent payout");
    expect(moolrePurposeLabel("refund")).toBe("Refund");
    expect(moolreErrorText("with_paystack")).toMatch(/Paystack has/);
  });
});
