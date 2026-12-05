import { describe, expect, it } from "vitest";
import { readRetryAnswer, summaryLine, whyNotRetry, type FreshOrder } from "./retryAll";

const base: FreshOrder = {
  status: "failed_needs_review", payment_status: "succeeded",
  failure_reason: "number_check_unavailable: This bundle isn't available right now. Please choose another MTN bundle.",
  supplier_order_reference: null, supplier_purchase_id: null, admin_resolution_status: "processing", send_lock_until: null,
};
const now = Date.parse("2026-12-05T21:00:00Z");

describe("retry all: which orders may be sent again", () => {
  it("sends a paid number-check refusal with nothing at the supplier", () => {
    expect(whyNotRetry(base, now)).toBeNull();
    expect(whyNotRetry({ ...base, send_lock_until: "2026-12-05T20:50:00Z" }, now)).toBeNull();
  });
  it("never sends an order that has moved on, has a supplier reference, is held or is being sent", () => {
    expect(whyNotRetry(null, now)).toBe("not found");
    expect(whyNotRetry({ ...base, status: "processing" }, now)).toBe("now processing");
    expect(whyNotRetry({ ...base, status: "delivered" }, now)).toBe("now delivered");
    expect(whyNotRetry({ ...base, status: "refunded" }, now)).toBe("now refunded");
    expect(whyNotRetry({ ...base, payment_status: "refunded" }, now)).toBe("not paid");
    expect(whyNotRetry({ ...base, failure_reason: "duplicate_in_flight: An identical order" }, now)).toBe("no longer a number check refusal");
    expect(whyNotRetry({ ...base, supplier_order_reference: "API-1" }, now)).toBe("has a supplier reference");
    expect(whyNotRetry({ ...base, supplier_purchase_id: "p1" }, now)).toBe("has a supplier reference");
    expect(whyNotRetry({ ...base, admin_resolution_status: "awaiting_verification" }, now)).toBe("on MTN verification hold");
    expect(whyNotRetry({ ...base, send_lock_until: "2026-12-05T21:02:00Z" }, now)).toBe("a send is already in progress");
  });
});

describe("retry all: reading the server's answer", () => {
  it("stops on anything it cannot read, because that order may have reached the supplier", () => {
    expect(readRetryAnswer({ error: { message: "Failed to fetch" } }).kind).toBe("stop");
    expect(readRetryAnswer({ data: null }).kind).toBe("stop");
    expect(readRetryAnswer({ data: { result: {} } }).kind).toBe("stop");
  });
  it("stops when the supplier has no money", () => {
    expect(readRetryAnswer({ data: { result: { status: "failed_needs_review", reason: "Insufficient wallet balance" } } })).toEqual({ kind: "stop", reason: "the supplier has no money" });
  });
  it("goes on after a send, a refusal or a server refusal to send", () => {
    expect(readRetryAnswer({ data: { result: { status: "processing" } } })).toEqual({ kind: "sent", status: "processing" });
    expect(readRetryAnswer({ data: { result: { status: "delivered" } } }).kind).toBe("sent");
    expect(readRetryAnswer({ data: { result: { status: "failed_needs_review", reason: "number_check_unavailable" } } })).toEqual({ kind: "refused", reason: "number check unavailable" });
    expect(readRetryAnswer({ data: { error: "Not sent: earlier attempt open" } })).toEqual({ kind: "not_sent", reason: "Not sent: earlier attempt open" });
  });
  it("sums up a run", () => {
    expect(summaryLine({ sent: 12, refused: 4, skipped: 1, stopped: null })).toBe("12 sent · 4 refused again · 1 skipped");
    expect(summaryLine({ sent: 3, refused: 0, skipped: 0, stopped: "the supplier has no money" })).toBe("3 sent. Stopped: the supplier has no money");
  });
});
