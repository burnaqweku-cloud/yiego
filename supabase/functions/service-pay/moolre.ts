/* Moolre for DY Services (5 Dec 2026, owner: Moolre takes every payment Paystack would). The calls live here, beside
   index.ts, with this function's own database client; the only thing shared with the data checkout is the Moolre
   protocol (../_shared/moolreCore.ts: pure, tested by src/lib/moolre.test.ts). Keys come from
   phase1.moolre_credentials() (service role only, never the private key). A payment is settled only by
   phase1.moolre_settle, the same place the callback (moolre-webhook) settles it, so it is settled once. */
import { MOOLRE_API, moolreLinkBody, moolreReceived, readMoolreStatus, safeMoolreLink } from "../_shared/moolreCore.ts";

interface Keys { user: string; pubkey: string; account: string }
/** The little of the database client this file needs. */
interface Db { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> }

async function keys(db: Db): Promise<Keys | null> {
  const { data, error } = await db.rpc("moolre_credentials");
  if (error) return null;
  const d = (data ?? null) as { user?: string; pubkey?: string; account?: string } | null;
  return d?.user && d.pubkey && d.account ? { user: d.user, pubkey: d.pubkey, account: d.account } : null;
}

async function post(k: Keys, path: string, body: Record<string, unknown>) {
  const res = await fetch(`${MOOLRE_API}${path}`, { method: "POST", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", "X-API-USER": k.user, "X-API-PUBKEY": k.pubkey }, body: JSON.stringify(body) });
  return { ok: res.ok, payload: await res.json().catch(() => null) };
}

/** Is Moolre taking this payment? The same switch as every other checkout (site_settings 'moolre'); in "Split" mode
 *  it depends on the amount the buyer is about to pay (20 Dec 2026). */
export async function moolreOn(db: Db, userId: string | null, amount: number): Promise<boolean> {
  const { data } = await db.rpc("moolre_on_for", { p_user: userId, p_amount: amount });
  return data === true;
}

/** A one-payment Moolre link for our reference, or null (the order then goes to Paystack as before). */
export async function moolreLink(db: Db, input: { amount: number; reference: string; email: string; redirect: string }): Promise<string | null> {
  try {
    const k = await keys(db);
    if (!k) return null;
    const callback = `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "")}/functions/v1/moolre-webhook`;
    const r = await post(k, "/embed/link", moolreLinkBody({ ...input, account: k.account, callback }));
    const link = safeMoolreLink(r.payload?.data?.authorization_url);
    if (r.ok && Number(r.payload?.status) === 1 && r.payload?.code === "POS09" && link) return link;
    console.log("moolre link refused", String(r.payload?.code ?? ""), String(r.payload?.message ?? "").slice(0, 120));
    return null;
  } catch (e) { console.log("moolre link failed", (e instanceof Error ? e.message : String(e)).slice(0, 120)); return null; }
}

/** Asks Moolre whether our reference was paid and, if it was, settles it (once). "not_paid" otherwise. */
export async function moolreCheck(db: Db, reference: string): Promise<string> {
  try {
    const k = await keys(db);
    if (!k) return "not_paid";
    const r = await post(k, "/open/transact/status", { type: 1, idtype: "1", id: reference, accountnumber: k.account });
    const s = readMoolreStatus(r.payload, reference);
    if (!r.ok || !s.paid) return "not_paid";
    const { data, error } = await db.rpc("moolre_settle", { p_reference: reference, p_amount: s.amount, p_value: moolreReceived(r.payload), p_txid: s.transactionId, p_source: "reconcile" });
    const d = (data ?? null) as { result?: unknown; status?: unknown } | null;
    return error ? "error" : String(d?.result ?? d?.status ?? "");
  } catch { return "not_paid"; }
}
