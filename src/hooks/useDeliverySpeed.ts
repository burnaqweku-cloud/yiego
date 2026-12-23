import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { cached, isFresh } from "@/lib/requestCache";
import { bootstrapOnce } from "@/lib/bootstrap";
import { loadPhase1Networks } from "@/lib/phase1-api";

/* Per-network delivery speed for the catalogue. Middle value of: orders still waiting (time waited so far)
   + orders delivered that were paid in the last hour (time taken). Nothing to measure -> "delivering fast" (the owner resets the figure when deliveries are quick). */
export interface NetworkSpeed { window: "1h" | "none"; sample: number; median_minutes: number; at_least?: boolean; paused?: boolean;
  /** The longest wait since payment of an order still in progress (one far-off stuck order left out), for the slow range. */
  longest_minutes?: number }
const SPEED_SHARE_MS = 10_000;
export function useDeliverySpeed() {
  const [speeds, setSpeeds] = useState<Record<string, NetworkSpeed>>({});
  useEffect(() => {
    let cancelled = false;
    const p1 = (supabase as unknown as { schema: (s: string) => { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: Record<string, NetworkSpeed> | null; error: unknown }> } }).schema("phase1");
    // A fresh reading on every page open (owner, 30 Oct: keep the speed exactly as live as before). The 10 s copy only
    // lets the many bundle cards on one page share a single request instead of each asking.
    const speed = (isFresh("public:delivery-speed", SPEED_SHARE_MS) ? Promise.resolve() : bootstrapOnce()).then(() => cached("public:delivery-speed", SPEED_SHARE_MS, async () => { const { data, error } = await p1.rpc("delivery_speed_by_network", {}); return { data: data ?? {}, ok: !error }; }, { keep: (v) => v.ok }));
    void Promise.all([speed, loadPhase1Networks()]).then(([{ data }, nets]) => {
      if (cancelled) return;
      const next: Record<string, NetworkSpeed> = { ...data };
      for (const n of nets.data ?? []) {
        if (!next[n.name]) next[n.name] = { window: "none", sample: 0, median_minutes: 0 };   // nothing to measure
        if (n.is_paused) next[n.name] = { ...next[n.name], paused: true };
      }
      setSpeeds(next);
    });
    return () => { cancelled = true; };
  }, []);
  return speeds;
}
export function speedLabel(s: NetworkSpeed | undefined): string | null {
  if (!s) return null;
  const m = Math.round(s.median_minutes);
  // An hour or more in hours and minutes ("6 hr 20 min"), never decimal hours (owner, 18 Nov 2026).
  const core = m < 1 ? "under a minute" : m < 60 ? `${m} min` : m % 60 === 0 ? `${m / 60} hr` : `${Math.floor(m / 60)} hr ${m % 60} min`;
  return s.at_least ? `over ${core}` : m < 1 ? core : `~${core}`;
}
/** "about 20 minutes" / "over 5 hours" from a measurement, or null when nothing is measured. */
export function speedPhrase(s: NetworkSpeed | undefined): string | null {
  if (!s || s.paused || s.window === "none" || s.sample === 0) return null;
  const m = Math.round(s.median_minutes);
  // An hour or more in hours and minutes ("1 hr 20 min"), never "about an hour" or rounded hours (owner, 18 Nov 2026).
  const core = m < 1 ? "under a minute" : m < 60 ? `${m} minute${m === 1 ? "" : "s"}` : m % 60 === 0 ? (m === 60 ? "1 hour" : `${m / 60} hours`) : `${Math.floor(m / 60)} hr ${m % 60} min`;
  if (s.at_least) return `over ${core}`;
  return m < 1 ? core : `about ${core}`;
}
/** Green up to two hours (owner, 23 Dec 2026: "green when order is within an hour or even like 2 hours, because it's
    still fair for a website selling data"); before that day amber started at 30 minutes. The one line every speed
    screen uses: the pill, the latest-delivery card, the slow range and the admin "Last delivered" card. */
export const SLOW_AFTER_MINUTES = 120;
/** Wording + tone for the pill. Slow (over SLOW_AFTER_MINUTES) shows amber so delays are visible, not hidden in a number. */
export function speedPill(s: NetworkSpeed | undefined, network = "MTN"): { text: string; slow: boolean; paused?: boolean } | null {
  if (!s) return null;
  if (s.paused) return { text: `${network} not taking orders right now · check back later`, slow: false, paused: true };
  if (s.window === "none" || s.sample === 0) return { text: `${network} delivering fast`, slow: false };
  const label = speedLabel(s); if (!label) return null;
  const slow = s.median_minutes > SLOW_AFTER_MINUTES;
  return { text: `${network} delivering in ${label}`, slow };
}
