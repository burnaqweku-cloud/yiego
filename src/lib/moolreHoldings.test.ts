import { describe, expect, it } from "vitest";
import { moolreHeld, MOOLRE_READING_MAX_AGE_MS } from "./moolreHoldings";

describe("moolreHeld", () => {
  const now = Date.parse("2026-12-05T16:00:00Z");
  it("uses a fresh good reading", () => {
    expect(moolreHeld({ ok: true, balance: "69.68", read_at: "2026-12-05T15:59:00Z" }, now)).toEqual({ balance: 69.68, readAt: "2026-12-05T15:59:00Z" });
  });
  it("never uses a missing, failed, negative or old reading", () => {
    expect(moolreHeld(null, now)).toBeNull();
    expect(moolreHeld({ ok: false, balance: null, read_at: null }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: "-1", read_at: "2026-12-05T15:59:00Z" }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: "abc", read_at: "2026-12-05T15:59:00Z" }, now)).toBeNull();
    expect(moolreHeld({ ok: true, balance: 10, read_at: new Date(now - MOOLRE_READING_MAX_AGE_MS - 1000).toISOString() }, now)).toBeNull();
  });
});
