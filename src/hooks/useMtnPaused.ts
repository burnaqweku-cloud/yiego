import { useEffect, useState } from "react";
import { loadPhase1Products, type Phase1Product } from "@/lib/phase1-api";
import { loadPublicMtnMaintenance } from "@/lib/mtnMaintenance";
import { visibleInterval } from "@/lib/requestCache";

/** True when every MTN bundle in the live catalogue is paused (the admin switched MTN off). */
export function mtnAllPaused(products: Pick<Phase1Product, "app_product_code" | "is_paused">[]): boolean {
  const mtn = products.filter((p) => (p.app_product_code ?? "").startsWith("mtn"));
  return mtn.length > 0 && mtn.every((p) => p.is_paused);
}

let cache: { at: number; value: Promise<boolean> } | null = null;
function loadPaused(): Promise<boolean> {
  if (!cache || Date.now() - cache.at > 60_000) {
    cache = { at: Date.now(), value: loadPhase1Products().then((r) => (!r.error ? mtnAllPaused(r.data) : false)).catch(() => false) };
  }
  return cache.value;
}

/** Null until the live catalogue answers, so return messaging never flashes while availability is unknown. */
export function useMtnPausedState(): boolean | null {
  const [paused, setPaused] = useState<boolean | null>(null);
  useEffect(() => {
    let on = true;
    void loadPaused().then((v) => { if (on) setPaused(v); });
    return () => { on = false; };
  }, []);
  return paused;
}

export function useMtnPaused(): boolean {
  return useMtnPausedState() === true;
}

/** The special MTN portal-maintenance banner/panels. Purchase availability remains the ordinary network switch's job.
   Both parts refresh while the page is open, so the master's notice switch reaches visitors without a reload. */
export function useMtnMaintenance(): boolean {
  const [paused, setPaused] = useState(false);
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    let on = true;
    const read = () => {
      void loadPaused().then((v) => { if (on) setPaused(v); });
      void loadPublicMtnMaintenance().then((v) => { if (on) setEnabled(v); });
    };
    read();
    const stop = visibleInterval(read, 60_000);
    return () => { on = false; stop(); };
  }, []);
  return paused && enabled;
}
