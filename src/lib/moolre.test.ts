import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  moolreAsk, moolreCustomerPesewas, moolreEventName, moolreLinkBody, moolrePaidMatches, moolreReceived, moolreSignatureHeader, parseMoolreSignature, readMoolreStatus, safeMoolreLink,
  storableMoolreCallback, verifyMoolreSignature,
} from "../../supabase/functions/_shared/moolreCore";

/* Moolre step 1 (5 Dec 2026): supabase/functions/_shared/moolreCore.ts */
const SECRET = "test-secret-not-real";
const body = JSON.stringify({ status: 1, code: "P01", data: { txstatus: 1, externalref: "YG-ABC", amount: "10.40" }, event: "payment.succeeded" });

describe("Moolre callback signature", () => {
  it("accepts Moolre's own signature over '<t>.<raw body>'", async () => {
    const t = 1_800_000_000;
    const v1 = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
    expect(await verifyMoolreSignature(body, `t=${t},v1=${v1}`, SECRET, t + 10)).toBe(true);
    expect(await moolreSignatureHeader(body, SECRET, t)).toBe(`t=${t},v1=${v1}`);
  });

  it("refuses a changed body, a wrong secret, an old or future timestamp and junk headers", async () => {
    const t = 1_800_000_000;
    const header = await moolreSignatureHeader(body, SECRET, t);
    expect(await verifyMoolreSignature(body.replace("10.40", "1040.00"), header, SECRET, t)).toBe(false);
    expect(await verifyMoolreSignature(body, header, "other", t)).toBe(false);
    expect(await verifyMoolreSignature(body, header, SECRET, t + 301)).toBe(false);
    expect(await verifyMoolreSignature(body, header, SECRET, t - 301)).toBe(false);
    for (const h of [null, "", "t=abc,v1=00", `v1=${"a".repeat(64)}`, `t=${t}`, `t=${t},v1=${"z".repeat(64)}`]) {
      expect(await verifyMoolreSignature(body, h, SECRET, t)).toBe(false);
    }
    expect(await verifyMoolreSignature(body, header, "", t)).toBe(false);
  });

  it("parses the header in any order", () => {
    expect(parseMoolreSignature(` v1=${"A".repeat(64)} , t=12 `)).toEqual({ t: 12, v1: "a".repeat(64) });
  });
});

describe("Moolre payment status", () => {
  it("is paid only for txstatus 1 on exactly our reference with an amount", () => {
    expect(readMoolreStatus({ status: 1, data: { txstatus: 1, externalref: "YG-1", amount: "5.20", transactionid: "31772290" } }, "YG-1"))
      .toEqual({ paid: true, state: "paid", amount: 5.2, transactionId: "31772290" });
    expect(readMoolreStatus({ data: { txstatus: 1, externalref: "YG-2", amount: "5.20" } }, "YG-1").paid).toBe(false);
    expect(readMoolreStatus({ data: { txstatus: 1, externalref: "YG-1", amount: "0" } }, "YG-1").paid).toBe(false);
  });

  it("keeps unknown outcomes pending, never failed", () => {
    expect(readMoolreStatus({ status: 1, code: "SS07", data: { txstatus: 3 } }, "YG-1").state).toBe("not_found");
    expect(readMoolreStatus({ data: { txstatus: 0, externalref: "YG-1" } }, "YG-1").state).toBe("pending");
    expect(readMoolreStatus({ data: { txstatus: 2, externalref: "YG-1" } }, "YG-1").state).toBe("failed");
    expect(readMoolreStatus({ status: 0, code: "TP18" }, "YG-1").state).toBe("unknown");
    expect(readMoolreStatus(null, "YG-1").state).toBe("unknown");
  });
});

describe("Moolre payment links", () => {
  it("builds a one-payment link body asking the amount that leaves the customer paying our price", () => {
    expect(moolreLinkBody({ amount: 10.4, reference: "YG-1", email: "a@b.co", account: "11079206079136", redirect: "https://datayego.com/payment/success" })).toEqual({
      type: 1, amount: "9.80", currency: "GHS", email: "a@b.co", externalref: "YG-1", reusable: "0", accountnumber: "11079206079136",
      redirect: "https://datayego.com/payment/success",
    });
    expect(() => moolreLinkBody({ amount: 0, reference: "YG-1", email: "a@b.co", account: "1" })).toThrow();
    expect(() => moolreLinkBody({ amount: 5, reference: "", email: "a@b.co", account: "1" })).toThrow();
  });

  it("only sends payers to Moolre's own https pages", () => {
    expect(safeMoolreLink("https://pos.moolre.com/RZWs1yB6")).toBe("https://pos.moolre.com/RZWs1yB6");
    for (const bad of ["http://pos.moolre.com/x", "https://moolre.com.evil.io/x", "https://evilmoolre.com/x", "javascript:alert(1)", null]) expect(safeMoolreLink(bad)).toBeNull();
  });
});

describe("Moolre callbacks as stored", () => {
  it("never keeps the secret Moolre echoes back", () => {
    const stored = storableMoolreCallback({ event: "payment.succeeded", data: { externalref: "YG-1", secret: "s3cret" } });
    expect(JSON.stringify(stored)).not.toContain("s3cret");
    expect((stored.data as Record<string, unknown>).externalref).toBe("YG-1");
  });

  it("names the event, falling back to the code", () => {
    expect(moolreEventName({ event: "payment.failed" })).toBe("payment.failed");
    expect(moolreEventName({ code: "P01" })).toBe("payment.succeeded");
    expect(moolreEventName({ code: "P02" })).toBe("payment.failed");
    expect(moolreEventName({ event: "<script>" })).toBe("unknown");
  });
});

describe("What reached our Moolre wallet", () => {
  it("reads data.value, and never turns a missing value into 0", () => {
    expect(moolreReceived({ data: { amount: "101", value: "98.97" } })).toBe(98.97);
    expect(moolreReceived({ data: { value: 1 } })).toBe(1);
    for (const p of [{ data: { value: null } }, { data: {} }, { data: { value: "" } }, null, { data: { value: "abc" } }, { data: { value: -1 } }]) expect(moolreReceived(p)).toBeNull();
  });
});

/* 6 Dec 2026: the customer pays only our price + 4%; Moolre's fee (1%, min 0.50, max 10, + network fee up to 1%) is
   ours. These pairs are also checked against phase1.moolre_ask in the database: keep both in step. */
export const MOOLRE_ASK_TABLE: [number, number][] = [
  [4.26, 3.72], [9.36, 8.77], [21.84, 21.13], [6.24, 5.68], [14.04, 13.41], [20.8, 20.1], [10.4, 9.8], [1, 0.49],
  [50, 49.01], [51, 50], [60, 58.82], [104, 101.96], [1040, 1019.8], [2000, 1970.3], [0.55, 0.55], [0.6, 0.1],
];

describe("Moolre: the customer pays only our price", () => {
  it("asks Moolre for less, so price + Moolre's fee is our price (owner's GH₵4.26 → 4.80 example)", () => {
    expect(moolreAsk(4.26)).toBe(3.72);
    expect(moolreCustomerPesewas(372)).toBe(426);
    for (const [total, ask] of MOOLRE_ASK_TABLE) expect(moolreAsk(total)).toBe(ask);
  });
  it("never makes the customer pay more than our price, and comes as close as a pesewa allows", () => {
    for (let t = 62; t <= 200000; t += t < 2000 ? 1 : 997) {
      const ask = Math.round(moolreAsk(t / 100) * 100);
      expect(moolreCustomerPesewas(ask)).toBeLessThanOrEqual(t);
      expect(moolreCustomerPesewas(ask + 1)).toBeGreaterThan(t);
    }
  });
  it("asks the full amount when there is nothing to absorb the minimum fee from", () => {
    expect(moolreAsk(0.55)).toBe(0.55);
    expect(moolreAsk(0.59)).toBe(0.59);
    expect(moolreAsk(0.6)).toBe(0.1);
  });
  it("accepts a payment of the asked amount or of the full amount, nothing else", () => {
    expect(moolrePaidMatches(3.72, 4.26)).toBe(true);
    expect(moolrePaidMatches(4.26, 4.26)).toBe(true);
    expect(moolrePaidMatches(3.71, 4.26)).toBe(true);
    expect(moolrePaidMatches(3.6, 4.26)).toBe(false);
    expect(moolrePaidMatches(4.0, 4.26)).toBe(false);
    expect(moolrePaidMatches(Number.NaN, 4.26)).toBe(false);
  });
});
