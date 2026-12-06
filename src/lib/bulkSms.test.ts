import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { EMPTY_FORM, buildFilters, hasFilters, creditCheck, creditsFor, creditsUsed, durationText, filterSummary, finishAt, friendlyBulkError, handled, hourLabel, phaseLabel, problemText, sendingTime, SPEEDS, speedText, textProblem, type BulkSend } from "@/lib/bulkSms";

const FAST_BACK = "Good news! Fast delivery is back. Your orders now arrive in minutes again. Buy now at datayego.com";

describe("bulk texts: words the networks drop", () => {
  it("passes the owner's fast-delivery text (datayego.com is fine)", () => {
    expect(textProblem(FAST_BACK)).toBeNull();
    expect(FAST_BACK.length).toBe(98);
  });
  it("gives the same answers as phase1.bulk_sms_text_problem", () => {
    expect(textProblem("Get 2GB now")).toBe("word:GB");
    expect(textProblem("Your 5 GB bundle")).toBe("word:bundle");
    expect(textProblem("MTN is fast")).toBe("word:mtn");
    expect(textProblem("Buy data today")).toBe("word:data");
    expect(textProblem("Gbolahan says hi")).toBeNull();
    expect(textProblem("price ₵4")).toBe("special_characters");
    expect(textProblem("see https://x.com")).toBe("word:link");
    expect(textProblem("go to www.x.com")).toBe("word:link");
    expect(textProblem("Your Results Checker")).toBe("word:results checker");
    expect(textProblem("line one\nline two")).toBeNull();
    expect(textProblem("   ")).toBe("empty");
    expect(textProblem("a".repeat(161))).toBe("too_long");
    expect(textProblem("a".repeat(160))).toBeNull();
  });
  it("says what to do in plain words", () => {
    expect(problemText("word:mtn")).toContain('"mtn"');
    expect(problemText("too_long")).toContain("160");
    expect(friendlyBulkError("text_problem:word:GB")).toContain('"GB"');
    expect(friendlyBulkError("one_already_running")).toContain("Another bulk text");
    expect(friendlyBulkError("master_required")).toContain("owner");
  });
});

describe("bulk texts: timing", () => {
  it("adds up the sending time: 1,216 texts 30 seconds apart", () => {
    expect(durationText(sendingTime(1216, 30))).toBe("10 hr 8 min");
    expect(durationText(sendingTime(3, 30))).toBe("1 min");
    expect(durationText(3_600_000)).toBe("1 hour");
  });
  it("only counts sending hours (Ghana = UTC)", () => {
    // 07:30 Ghana: nothing goes before 8am; 1,216 texts end at 8:00 + 10 h 7.5 min = 18:07:30 the same day.
    expect(finishAt(1216, 30, 8, 20, new Date("2026-12-06T07:30:00Z"))?.toISOString()).toBe("2026-12-06T18:07:30.000Z");
    // Starting at 18:00, two hours of sending tonight (240 texts), the rest from 8am tomorrow.
    expect(finishAt(1216, 30, 8, 20, new Date("2026-12-06T18:00:00Z"))?.toISOString()).toBe("2026-12-07T16:07:30.000Z");
    expect(finishAt(0, 30, 8, 20, new Date())).toBeNull();
  });
  it("sends in groups: 1,217 numbers, 50 a minute, take 24 minutes", () => {
    // 25 requests (24 full groups of 50 and one of 17), one a minute: the last goes 24 minutes after the first.
    expect(durationText(sendingTime(1217, 60, 50))).toBe("24 min");
    expect(durationText(sendingTime(1217, 60, 100))).toBe("12 min");
    expect(finishAt(1217, 60, 8, 20, new Date("2026-12-06T10:00:00Z"), 50)?.toISOString()).toBe("2026-12-06T10:24:00.000Z");
    // 70,000 at 100 a minute: 700 requests, 11 hr 39 min of sending.
    expect(durationText(sendingTime(70000, 60, 100))).toBe("11 hr 39 min");
  });
  it("says how fast in plain words", () => {
    expect(speedText(50, 60)).toBe("50 every minute");
    expect(speedText(1, 30)).toBe("one every 30 s");
    expect(speedText(undefined, 30)).toBe("one every 30 s");
    expect(SPEEDS.map((x) => x.label)).toEqual(["50 a minute", "100 a minute", "One every 30 s"]);
  });
  it("names the hours the way people say them", () => {
    expect(hourLabel(8)).toBe("8am");
    expect(hourLabel(20)).toBe("8pm");
    expect(hourLabel(12)).toBe("12pm");
    expect(hourLabel(24)).toBe("midnight");
  });
});

describe("bulk texts: where a send stands", () => {
  const send = (over: Partial<BulkSend>): BulkSend => ({ id: "x", message: FAST_BACK, sender: "Dyverify", audience: "own_customers", gap_seconds: 30, from_hour: 8, to_hour: 20,
    status: "running", total: 10, next_at: "", created_at: "", updated_at: "", finished_at: null, counts: {}, hour_now: 10, ...over });
  it("says Sending in hours and Waiting for the start time outside them", () => {
    expect(phaseLabel(send({}))).toBe("Sending");
    expect(phaseLabel(send({ hour_now: 21 }))).toBe("Waiting for 8am");
    expect(phaseLabel(send({ status: "paused" }))).toBe("Paused");
    expect(phaseLabel(send({ status: "done" }))).toBe("Finished");
  });
  it("counts what has been handled", () => {
    expect(handled(send({ counts: { waiting: 6, sending: 1, delivered: 2, sent: 1 } }))).toBe(3);
  });
});

describe("bulk texts: filters", () => {
  it("sends only the order for an untouched form: everyone, most orders first", () => {
    const f = buildFilters("own_customers", EMPTY_FORM);
    expect(f).toEqual({ order_by: "most_orders" });
    expect(hasFilters(f)).toBe(false);
    expect(filterSummary("own_customers", f)).toEqual(["Everyone", "Most orders first"]);
    expect(filterSummary("own_customers", {})).toEqual(["Everyone"]);
  });
  it("can send to the most recent buyers first instead", () => {
    const f = buildFilters("own_customers", { ...EMPTY_FORM, orderBy: "recent", times: "5plus" });
    expect(f).toEqual({ min_orders: 5, order_by: "recent" });
    expect(hasFilters(f)).toBe(true);
    expect(filterSummary("own_customers", f)).toEqual(["Bought 5+ times", "Most recent first"]);
  });
  it("turns 'once only, not for 14 days' into what the server takes", () => {
    const f = buildFilters("own_customers", { ...EMPTY_FORM, times: "once", last: "before", days: "14" });
    expect(f).toEqual({ max_orders: 1, last_before_days: 14, order_by: "most_orders" });
    expect(filterSummary("own_customers", f)).toEqual(["Bought once only", "Not bought for 14 days or more", "Most orders first"]);
  });
  it("reads every customer filter", () => {
    const f = buildFilters("own_customers", { ...EMPTY_FORM, times: "custom", minOrders: "2", maxOrders: "4", last: "within", days: "30", since: "2026-11-20",
      networks: ["telecel", "mtn"], minSpent: "50", who: "guest", skipDays: "7" });
    expect(f).toEqual({ skip_texted_days: 7, min_orders: 2, max_orders: 4, last_within_days: 30, first_since: "2026-11-20", networks: ["mtn", "telecel"], min_spent: 50, who: "guest", order_by: "most_orders" });
    expect(filterSummary("own_customers", f)).toEqual(["Bought 2 to 4 times", "Bought in the last 30 days", "First order since 20 Nov 2026", "Bought MTN or Telecel", "Spent GH₵50+", "Guests only", "Not texted in the last 7 days", "Most orders first"]);
  });
  it("leaves out half-typed or pointless choices", () => {
    expect(buildFilters("own_customers", { ...EMPTY_FORM, times: "custom", minOrders: "", maxOrders: "abc", last: "within", days: "", minSpent: "0", networks: ["mtn", "telecel", "airteltigo"] })).toEqual({ order_by: "most_orders" });
  });
  it("gives agents only the group and the recent-text filter", () => {
    const f = buildFilters("agents", { ...EMPTY_FORM, times: "once", agentStatus: "awaiting_payment", skipDays: "3" });
    expect(f).toEqual({ skip_texted_days: 3, agent_status: "awaiting_payment" });
    expect(hasFilters(f)).toBe(true);
    expect(hasFilters({ agent_status: "active" })).toBe(false);
    expect(filterSummary("agents", f)).toEqual(["Approved, never paid", "Not texted in the last 3 days"]);
  });
});

describe("bulk texts: credits", () => {
  it("costs one credit per number", () => {
    expect(creditsFor(1217)).toBe(1217);
    expect(creditCheck(1217, 1946)).toEqual({ tone: "good", short: null });
    expect(creditCheck(1217, 1000)).toEqual({ tone: "warn", short: 217 });
    expect(creditCheck(10, null)).toEqual({ tone: "muted", short: null });
  });
  it("counts what a send has used: every text the provider took", () => {
    const s = { counts: { delivered: 61, sent: 14, sending: 1, not_delivered: 4, failed: 1, skipped: 2, waiting: 1133 } } as unknown as BulkSend;
    expect(creditsUsed(s)).toBe(79);
  });
});
