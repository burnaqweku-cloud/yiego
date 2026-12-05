import { describe, expect, it } from "vitest";
import { moolreHeld, MOOLRE_READING_MAX_AGE_MS } from "./moolreHoldings";

describe("moolreHeld", () => {
  const now = Date.parse("2026-12-05T16:00:00Z");
  it("uses a fresh good reading", () => {
    expect(moolreHeld({ ok: true, balance: "69.68", read_at: "2026-12-05T15:59:00Z" }, now)).toEqual({ balance: 69.68, feesPending: 0, feesListed: 0, feesTaken: 0, net: 69.68, readAt: "2026-12-05T15:59:00Z" });
  });
  it("takes off the fees Moolre lists but has not taken yet (5 Dec 2026: 364.64 shown, 32.43 listed)", () => {
    expect(moolreHeld({ ok: true, balance: "364.64", read_at: "2026-12-05T15:59:00Z", fees_ok: true, fees_pending: 32.43, fees_listed: 32.43, fees_taken: 0 }, now))
      .toEqual({ balance: 364.64, feesPending: 32.43, feesListed: 32.43, feesTaken: 0, net: 332.21, readAt: "2026-12-05T15:59:00Z" });
  });
  it("shows how much Moolre has actually taken once it starts", () => {
    expect(moolreHeld({ ok: true, balance: "352.64", read_at: "2026-12-05T15:59:00Z", fees_ok: true, fees_pending: 20.43, fees_listed: 32.43, fees_taken: 12 }, now))
      .toMatchObject({ feesListed: 32.43, feesTaken: 12, feesPending: 20.43, net: 332.21 });
  });
  it("shows no totals when the fees cannot be told", () => {
    expect(moolreHeld({ ok: true, balance: "364.64", read_at: "2026-12-05T15:59:00Z", fees_ok: false, fees_pending: null }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: "364.64", read_at: "2026-12-05T15:59:00Z", fees_ok: true, fees_pending: "x" }, now)).toBeNull();
  });
  it("never uses a missing, failed, negative or old reading", () => {
    expect(moolreHeld(null, now)).toBeNull();
    expect(moolreHeld({ ok: false, balance: null, read_at: null }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: "-1", read_at: "2026-12-05T15:59:00Z" }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: "abc", read_at: "2026-12-05T15:59:00Z" }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: 10, read_at: new Date(now - MOOLRE_READING_MAX_AGE_MS - 1000).toISOString() }, now)).toBeNull();
  });
});
