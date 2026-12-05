import { useCallback, useEffect, useState } from "react";
import { adminDatabase } from "@/lib/admin-data";

/* Money at Moolre on the Finance page, read live from Moolre (like Kora), never from our own records.
   Reading it needs Moolre's private key, which never leaves the database: phase1.admin_moolre_balance asks Moolre
   (p_refresh) and returns the newest good answer it has. */
export interface MoolreReading {
  ok: boolean; balance: number | string | null; read_at: string | null; pending?: boolean;
  /** Fees Moolre lists on payments that its balance has not lost yet (5 Dec 2026, owner: treat them as money we lose).
   *  fees_ok false = the transaction list is too old to tell, so no totals. Missing (older database) = none. */
  fees_ok?: boolean; fees_pending?: number | string | null;
  /** All fees Moolre has listed on payments, and how much of them its balance has actually lost so far. */
  fees_listed?: number | string | null; fees_taken?: number | string | null;
}

/** A reading older than this is not used for totals: profit never stands on an old Moolre figure. */
export const MOOLRE_READING_MAX_AGE_MS = 15 * 60 * 1000;

/** balance = what Moolre shows; feesPending = its listed fees not yet taken off; net = balance − feesPending, the figure
 *  Finance counts. */
export interface MoolreHeld { balance: number; feesPending: number; feesListed: number; feesTaken: number; net: number; readAt: string }

export function moolreHeld(reading: MoolreReading | null, now: number = Date.now()): MoolreHeld | null {
  if (!reading?.ok || reading.read_at == null || reading.balance == null) return null;
  const balance = Number(reading.balance);
  const at = Date.parse(reading.read_at);
  if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(at) || now - at > MOOLRE_READING_MAX_AGE_MS) return null;
  if (reading.fees_ok === false) return null;
  const fees = reading.fees_pending == null ? 0 : Number(reading.fees_pending);
  if (!Number.isFinite(fees) || fees < 0) return null;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const extra = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) && x > 0 ? r2(x) : 0; };
  return { balance: r2(balance), feesPending: r2(fees), feesListed: extra(reading.fees_listed), feesTaken: extra(reading.fees_taken), net: r2(balance - fees), readAt: reading.read_at };
}

type Rpc = { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
const rpc = (f: string, a: Record<string, unknown>) => (adminDatabase() as unknown as Rpc).rpc(f, a);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useMoolreHeld(enabled: boolean) {
  const [reading, setReading] = useState<MoolreReading | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setFailed(false); setReading(null);
    try {
      const first = await rpc("admin_moolre_balance", { p_refresh: true });
      if (first.error) throw new Error("unavailable");
      let r = first.data as MoolreReading;
      // Moolre usually answers within a second; ask again for up to 6 seconds.
      for (let i = 0; i < 6 && r?.pending; i++) {
        await wait(1000);
        const next = await rpc("admin_moolre_balance", { p_refresh: false });
        if (next.error) throw new Error("unavailable");
        r = next.data as MoolreReading;
      }
      if (!moolreHeld(r)) throw new Error("incomplete");
      setReading(r);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);
  return { reading, held: moolreHeld(reading), loading, failed, load };
}
