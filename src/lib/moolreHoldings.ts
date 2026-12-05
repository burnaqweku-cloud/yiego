import { useCallback, useEffect, useState } from "react";
import { adminDatabase } from "@/lib/admin-data";

/* Money at Moolre on the Finance page, read live from Moolre (like Kora), never from our own records.
   Reading it needs Moolre's private key, which never leaves the database: phase1.admin_moolre_balance asks Moolre
   (p_refresh) and returns the newest good answer it has. */
export interface MoolreReading { ok: boolean; balance: number | string | null; read_at: string | null; pending?: boolean }

/** A reading older than this is not used for totals: profit never stands on an old Moolre figure. */
export const MOOLRE_READING_MAX_AGE_MS = 15 * 60 * 1000;

export function moolreHeld(reading: MoolreReading | null, now: number = Date.now()): { balance: number; readAt: string } | null {
  if (!reading?.ok || reading.read_at == null || reading.balance == null) return null;
  const balance = Number(reading.balance);
  const at = Date.parse(reading.read_at);
  if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(at) || now - at > MOOLRE_READING_MAX_AGE_MS) return null;
  return { balance: Math.round(balance * 100) / 100, readAt: reading.read_at };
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
