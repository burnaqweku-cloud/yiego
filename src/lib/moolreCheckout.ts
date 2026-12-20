import { supabase } from "@/integrations/supabase/client";

/* Moolre (5 Dec 2026): signed-in buyers' online payments go to moolre-pay instead of the usual checkout when the
   database says so (phase1.my_moolre_checkout: site_settings 'moolre' everyone, or "split" since 20 Dec 2026). In
   split mode moolre-pay, which knows the amount, hands a payment under the split amount straight to the usual checkout
   with the buyer's own sign-in. Any error here means the usual checkout. */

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
