import { supabase } from "@/integrations/supabase/client";
import { cached } from "@/lib/requestCache";

/* The special MTN portal-maintenance experience, separate from the ordinary network pause. Missing older server
   functions and failed decorative reads mean On, so the existing notice never disappears because of a read error. */
export function mtnMaintenanceEnabled(raw: unknown): boolean {
  if (raw === false) return false;
  if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).enabled === false) return false;
  return true;
}

export function showMtnMaintenance(allPaused: boolean, setting: unknown): boolean {
  return allPaused && mtnMaintenanceEnabled(setting);
}

interface RpcClient { rpc<T>(name: string, args?: Record<string, unknown>): PromiseLike<{ data: T | null; error: { message: string } | null }> }
const db = () => (supabase as unknown as { schema(name: string): RpcClient }).schema("phase1");

export async function loadPublicMtnMaintenance(): Promise<boolean> {
  try {
    return await cached("public:mtn-maintenance", 30_000, async () => {
      const { data, error } = await db().rpc<unknown>("public_mtn_maintenance_enabled");
      return { ok: !error, enabled: error ? true : mtnMaintenanceEnabled(data) };
    }, { keep: (v) => v.ok }).then((v) => v.enabled);
  } catch { return true; }
}
