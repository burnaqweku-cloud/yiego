import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/bootstrap", () => ({ bootstrapOnce: () => Promise.resolve() }));
vi.mock("@/lib/phase1-api", () => ({ loadPhase1Networks: () => Promise.resolve({ data: [] }) }));
import type { NetworkSpeed } from "@/hooks/useDeliverySpeed";
import { clockParts, dayLabel, deliveryToShow, FRESH_HOURS, MAX_MINUTES, networkMark, readFeed, readLatest, rightNow, tookLabel, withLatest } from "./latestDelivery";
import { speedPhrase, speedPill } from "@/hooks/useDeliverySpeed";

const at = (iso: string) => Date.parse(iso);
const row = (over: Record<string, unknown> = {}) => ({ gb: 1, phone: "055*****15", paid_at: "2026-11-14T13:03:15.9+00:00", delivered_at: "2026-11-14T13:20:07.4+00:00", age_seconds: 381, ...over });
const quick: NetworkSpeed = { window: "1h", sample: 5, median_minutes: 24.8 };
const quiet: NetworkSpeed = { window: "none", sample: 0, median_minutes: 0 };

describe("reading the latest deliveries", () => {
  it("keeps a real order, by network", () => {
    const all = readLatest({ MTN: row(), AirtelTigo: row({ gb: "1.00", phone: "027*****92" }) });
    expect(all.MTN).toEqual({ network: "MTN", gb: 1, paidAt: at("2026-11-14T13:03:15.9Z"), deliveredAt: at("2026-11-14T13:20:07.4Z"), ageSeconds: 381 });
    expect(all.AirtelTigo.gb).toBe(1);
  });

  it("drops anything it cannot stand behind", () => {
    expect(readLatest(null)).toEqual({});
    expect(readLatest([row()])).toEqual({});
    expect(readLatest({ MTN: row({ phone: "0551234515" }) }).MTN).not.toHaveProperty("phone"); // no number is ever kept
    expect(readLatest({ MTN: row({ gb: 0 }) })).toEqual({});
    expect(readLatest({ MTN: row({ paid_at: "nonsense" }) })).toEqual({});
    expect(readLatest({ MTN: row({ delivered_at: "2026-11-14T13:00:00+00:00" }) })).toEqual({}); // landed before it was paid
    expect(readLatest({ MTN: row({ age_seconds: -5 }) })).toEqual({});
    expect(readLatest({ MTN: "x" })).toEqual({});
  });
});

describe("whether the delivery is shown", () => {
  const all = readLatest({ MTN: row() });

  it("shows a quick, recent delivery while the network is not slow", () => {
    expect(deliveryToShow(all, "MTN", quick)?.gb).toBe(1);
    expect(deliveryToShow(all, "MTN", quiet)?.gb).toBe(1);
  });

  it("waits for the live speed before showing anything", () => {
    expect(deliveryToShow(all, "MTN", undefined)).toBeNull();
  });

  it("steps aside when the network is slow or paused right now", () => {
    expect(deliveryToShow(all, "MTN", { ...quick, median_minutes: 121 })).toBeNull();
    expect(deliveryToShow(all, "MTN", { ...quick, median_minutes: 125, at_least: true })).toBeNull();
    expect(deliveryToShow(all, "MTN", { ...quick, median_minutes: 95 })).not.toBeNull(); // green up to 2 hours (owner, 23 Dec 2026)
    expect(deliveryToShow(all, "MTN", { ...quiet, paused: true })).toBeNull();
  });

  it("never shows off a slow delivery", () => {
    const slow = readLatest({ MTN: row({ paid_at: "2026-11-14T11:19:00+00:00", delivered_at: "2026-11-14T13:20:01+00:00" }) });
    expect(deliveryToShow(slow, "MTN", quick)).toBeNull();
    expect(deliveryToShow(readLatest({ MTN: row({ paid_at: "2026-11-14T12:30:07.4+00:00" }) }), "MTN", quick)).not.toBeNull(); // 50 minutes: still green
    const edge = readLatest({ MTN: row({ paid_at: "2026-11-14T11:20:07.4+00:00" }) });
    expect((edge.MTN.deliveredAt - edge.MTN.paidAt) / 60_000).toBe(MAX_MINUTES);
    expect(deliveryToShow(edge, "MTN", quick)).not.toBeNull();
  });

  it("drops a delivery from too long ago", () => {
    expect(deliveryToShow(readLatest({ MTN: row({ age_seconds: FRESH_HOURS * 3600 }) }), "MTN", quick)).not.toBeNull();
    expect(deliveryToShow(readLatest({ MTN: row({ age_seconds: FRESH_HOURS * 3600 + 1 }) }), "MTN", quick)).toBeNull();
  });

  it("shows nothing for a network with no delivery", () => {
    expect(deliveryToShow(all, "Telecel", quiet)).toBeNull();
  });
});

describe("the owner's switch (Admin → Status)", () => {
  const slow = readLatest({ MTN: row({ paid_at: "2026-11-14T10:00:00+00:00" }) });
  it("is off unless the server plainly says it is on", () => {
    expect(readFeed({ MTN: row() }).always).toBe(false);
    expect(readFeed({ MTN: row(), _rule: { always: "true" } }).always).toBe(false);
    expect(readFeed(null).always).toBe(false);
    const on = readFeed({ MTN: row(), _rule: { always: true } });
    expect(on.always).toBe(true);
    expect(Object.keys(on.all)).toEqual(["MTN"]);                                      // the setting is never read as a network
  });
  it("the delivery-speed switch is on unless the server plainly says it is off", () => {
    expect(readFeed(null).speedOn).toBe(true);
    expect(readFeed({ MTN: row() }).speedOn).toBe(true);                               // older servers send no key: speed stays on
    expect(readFeed({ MTN: row(), _speed: { enabled: true } }).speedOn).toBe(true);
    expect(readFeed({ MTN: row(), _speed: { enabled: "false" } }).speedOn).toBe(true); // anything unclear means on
    const off = readFeed({ MTN: row(), _speed: { enabled: false } });
    expect(off.speedOn).toBe(false);
    expect(Object.keys(off.all)).toEqual(["MTN"]);                                     // the setting is never read as a network
  });
  it("on: shows a slow delivery, and shows it while the network is slow", () => {
    expect(deliveryToShow(slow, "MTN", quick)).toBeNull();
    expect(deliveryToShow(slow, "MTN", quick, true)?.gb).toBe(1);
    expect(deliveryToShow(slow, "MTN", { ...quick, median_minutes: 125, at_least: true }, true)).not.toBeNull();
  });
  it("on: still needs a recent delivery, a known speed and an open network", () => {
    expect(deliveryToShow(readLatest({ MTN: row({ age_seconds: FRESH_HOURS * 3600 + 1 }) }), "MTN", quick, true)).toBeNull();
    expect(deliveryToShow(slow, "MTN", undefined, true)).toBeNull();
    expect(deliveryToShow(slow, "MTN", { ...quiet, paused: true }, true)).toBeNull();
    expect(deliveryToShow(slow, "Telecel", quiet, true)).toBeNull();
  });
});

describe("the words on the card", () => {
  it("says how long it took the way a person would", () => {
    expect(tookLabel({ paidAt: 0, deliveredAt: 16.9 * 60_000 })).toBe("17 minutes");
    expect(tookLabel({ paidAt: 0, deliveredAt: 60_000 })).toBe("1 minute");
    expect(tookLabel({ paidAt: 0, deliveredAt: 35_000 })).toBe("1 minute");
    expect(tookLabel({ paidAt: 0, deliveredAt: 20_000 })).toBe("Under a minute");
    expect(tookLabel({ paidAt: 0, deliveredAt: 59 * 60_000 })).toBe("59 minutes");
    expect(tookLabel({ paidAt: 0, deliveredAt: 59.6 * 60_000 })).toBe("1 hour");
    expect(tookLabel({ paidAt: 0, deliveredAt: 61 * 60_000 })).toBe("1 hr 1 min");
    expect(tookLabel({ paidAt: 0, deliveredAt: 120 * 60_000 })).toBe("2 hours");
    expect(tookLabel({ paidAt: 0, deliveredAt: 585 * 60_000 })).toBe("9 hr 45 min");
  });

  it("splits the clock time so the period can be set small", () => {
    const local = new Date(2026, 10, 14, 13, 3, 15).getTime();
    expect(clockParts(local)).toEqual({ time: "1:03", period: "PM" });
    expect(clockParts(new Date(2026, 10, 14, 10, 45).getTime())).toEqual({ time: "10:45", period: "AM" });
  });

  it("names the day by the server's clock, not the phone's", () => {
    const evening = new Date(2026, 10, 14, 23, 50).getTime();
    expect(dayLabel({ deliveredAt: evening, ageSeconds: 5 * 60 })).toBe("Today");
    expect(dayLabel({ deliveredAt: evening, ageSeconds: 30 * 60 })).toBe("Yesterday");
  });

  it("describes right now in the catalogue's own words", () => {
    expect(rightNow(quick)).toBe("about 25 minutes");
    expect(rightNow(quiet)).toBe("delivering fast");
    expect(rightNow(undefined)).toBe("delivering fast");
  });

  it("marks each network", () => {
    expect(networkMark("MTN")).toEqual({ text: "MTN", tone: "mtn" });
    expect(networkMark("Telecel").tone).toBe("telecel");
    expect(networkMark("AirtelTigo")).toEqual({ text: "AT", tone: "at" });
  });
});

describe("every count follows the latest delivery while its card is on show (owner, 21 Nov 2026)", () => {
  // Paid 7:09, delivered 7:12: the card said "3 minutes" while the hour's middle value said "about 4 minutes".
  const three = readLatest({ MTN: row({ paid_at: "2026-11-21T07:09:00+00:00", delivered_at: "2026-11-21T07:12:00+00:00", age_seconds: 300 }) });
  const hour: NetworkSpeed = { window: "1h", sample: 6, median_minutes: 3.6, longest_minutes: 9 };

  it("the band's right-now line says the card's time", () => {
    expect(rightNow(hour)).toBe("about 4 minutes");
    expect(rightNow(hour, three.MTN)).toBe("about 3 minutes");
  });

  it("speed pills and lines use it too", () => {
    const live = withLatest({ MTN: hour }, { all: three, always: false, speedOn: true });
    expect(speedPill(live.MTN)?.text).toBe("MTN delivering in ~3 min");
    expect(speedPhrase(live.MTN)).toBe("about 3 minutes");
    expect(live.MTN.longest_minutes).toBeUndefined();
  });

  it("leaves a network alone when its card is not on show", () => {
    const slowHour: NetworkSpeed = { window: "1h", sample: 6, median_minutes: 130 };
    expect(withLatest({ MTN: slowHour }, { all: three, always: false, speedOn: true }).MTN).toEqual(slowHour);   // slow: the card steps aside
    expect(withLatest({ MTN: hour }, { all: {}, always: false, speedOn: true }).MTN).toEqual(hour);              // nothing delivered to show
    const paused: NetworkSpeed = { ...hour, paused: true };
    expect(withLatest({ MTN: paused }, { all: three, always: true, speedOn: true }).MTN).toEqual(paused);
  });

  it("with the owner's always-show switch, the shown delivery is the count even when slow", () => {
    const slowOne = readLatest({ MTN: row({ paid_at: "2026-11-21T05:00:00+00:00", delivered_at: "2026-11-21T06:20:00+00:00", age_seconds: 300 }) });
    const live = withLatest({ MTN: { window: "1h", sample: 6, median_minutes: 48 } }, { all: slowOne, always: true, speedOn: true });
    expect(speedPhrase(live.MTN)).toBe("about 1 hr 20 min");
  });
});
