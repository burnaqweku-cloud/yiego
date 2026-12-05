import { describe, expect, it } from "vitest";
import { paidWith, PAID_WITH_LABEL } from "./paymentMethod";

describe("paidWith", () => {
  const paid = "2026-12-05T15:00:00Z";
  it("names the gateway that took the money", () => {
    expect(paidWith({ paid_at: paid, payment_provider: "paystack" })).toBe("paystack");
    expect(paidWith({ paid_at: paid, payment_provider: "kora" })).toBe("kora");
    expect(paidWith({ paid_at: paid, payment_provider: "moolre" })).toBe("moolre");
    expect(PAID_WITH_LABEL[paidWith({ paid_at: paid, payment_provider: "moolre" })!]).toBe("MOOLRE");
  });
  it("says wallet for a wallet debit, even when the order still carries a gateway", () => {
    expect(paidWith({ paid_at: paid, wallet_ledger_entry_id: "w1", payment_provider: "paystack" })).toBe("wallet");
    expect(paidWith({ paid_at: paid, wallet_ledger_entry_id: "w1", payment_provider: null })).toBe("wallet");
  });
  it("gives no badge to an unpaid order or an unknown provider", () => {
    expect(paidWith({ paid_at: null, payment_provider: "moolre" })).toBeNull();
    expect(paidWith({ paid_at: paid, payment_provider: null })).toBeNull();
    expect(paidWith({ paid_at: paid, payment_provider: "something" })).toBeNull();
  });
});
