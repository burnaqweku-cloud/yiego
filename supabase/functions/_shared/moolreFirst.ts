/* Moolre first, for the checkouts that build their own Paystack link (network-pay, domain-purchase): when the Moolre
   switch is on for this payer (phase1.moolre_on_for), a Moolre link for our reference; otherwise, or when Moolre gives
   no link, null, and the caller goes on to Paystack as before. The caller records the payment_intents row with
   provider 'moolre' when this returns a link; moolre-webhook then settles it through phase1.moolre_settle. */
import { createSupabaseAdmin } from "./supabaseAdmin.ts";
import { createMoolreLink } from "./moolre.ts";

export async function moolreFirst(input: { payerUserId: string | null; amount: number; reference: string; email: string; redirect?: string }): Promise<string | null> {
  try {
    const { data: on } = await createSupabaseAdmin().rpc("moolre_on_for", { p_user: input.payerUserId, p_amount: input.amount });
    if (on !== true) return null;
    const callback = `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "")}/functions/v1/moolre-webhook`;
    const r = await createMoolreLink({ amount: input.amount, reference: input.reference, email: input.email || "stores@datayego.com", redirect: input.redirect, callback });
    return r.ok && r.link ? r.link : null;
  } catch {
    return null;
  }
}
