import { supabase } from "@/integrations/supabase/client";

/* Moolre (5 Dec 2026): some signed-in accounts pay online through Moolre instead of the usual checkout
   (site_settings 'moolre': admin accounts only while it is being tested). The database decides
   (phase1.my_moolre_checkout); moolre-pay checks the same rule again. Any error here means the usual checkout. */

type Rpc = { schema: (s: string) => { rpc: (name: string) => PromiseLike<{ data: unknown; error: unknown }> } };
let choice: { user: string; at: number; on: boolean } | null = null;
const KEEP_MS = 60_000;

/** True when this signed-in account should pay through Moolre right now. Asked at most once a minute per account. */
export async function paysThroughMoolre(): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user?.id;
    if (!user) return false;
    if (choice && choice.user === user && Date.now() - choice.at < KEEP_MS) return choice.on;
    const r = await (supabase as unknown as Rpc).schema("phase1").rpc("my_moolre_checkout");
    const on = !r.error && r.data === true;
    choice = { user, at: Date.now(), on };
    return on;
  } catch {
    return false;
  }
}

/** Tests only. */
export const forgetMoolreChoice = () => { choice = null; };
