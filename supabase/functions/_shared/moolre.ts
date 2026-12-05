/* Moolre (mobile money, Ghana). Keys are in Supabase Vault and reach the functions only through
   phase1.moolre_credentials() (service role only): username, public key, callback secret, wallet number.
   The private key (moves money out) is kept in the vault but never read by any function.

   Step 1 (5 Dec 2026): payment links + status checks + the callback (moolre-webhook). Customers' checkouts do not
   use Moolre yet: that comes with step 2 (gateway switch, finance account, refunds), after the owner's Moolre
   wallet is activated and a small real payment has gone through end to end. */
import { createSupabaseAdmin } from "./supabaseAdmin.ts";
import { MOOLRE_API, moolreLinkBody, readMoolreStatus, safeMoolreLink, type MoolreStatus } from "./moolreCore.ts";

export interface MoolreConfig { user: string; pubkey: string; callbackSecret: string; account: string }

let cached: { at: number; cfg: MoolreConfig | null } | null = null;

/** Moolre's keys, or null when they are not all set. Kept for 5 minutes in this function's memory. */
export async function moolreConfig(): Promise<MoolreConfig | null> {
  if (cached && Date.now() - cached.at < 300_000) return cached.cfg;
  const { data, error } = await createSupabaseAdmin().rpc("moolre_credentials");
  if (error) throw new Error("Moolre keys could not be read");
  const d = (data ?? null) as { user?: string; pubkey?: string; callback_secret?: string; account?: string } | null;
  const cfg = d?.user && d.pubkey && d.callback_secret && d.account ? { user: d.user, pubkey: d.pubkey, callbackSecret: d.callback_secret, account: d.account } : null;
  cached = { at: Date.now(), cfg };
  return cfg;
}

async function moolrePost(cfg: MoolreConfig, path: string, body: Record<string, unknown>, idempotencyKey?: string) {
  const response = await fetch(`${MOOLRE_API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-USER": cfg.user, "X-API-PUBKEY": cfg.pubkey, ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const payload = await response.json().catch(() => null);
  return { httpOk: response.ok, status: response.status, payload };
}

/** A one-payment Moolre link for OUR reference. ok only when Moolre answers POS09 with a link on its own https site. */
export async function createMoolreLink(input: { amount: number; reference: string; email: string; redirect?: string; callback?: string; metadata?: Record<string, unknown> }) {
  const cfg = await moolreConfig();
  if (!cfg) throw new Error("Moolre is not configured");
  const r = await moolrePost(cfg, "/embed/link", moolreLinkBody({ ...input, account: cfg.account }));
  const link = safeMoolreLink(r.payload?.data?.authorization_url);
  return { ok: r.httpOk && Number(r.payload?.status) === 1 && r.payload?.code === "POS09" && link !== null, status: r.status, link, code: r.payload?.code ?? null, message: r.payload?.message ?? null, payload: r.payload };
}

/** Asks Moolre whether OUR reference was paid. Never trust a callback or a redirect alone: this is the answer that counts. */
export async function checkMoolrePayment(reference: string): Promise<MoolreStatus & { ok: boolean; payload: unknown }> {
  const cfg = await moolreConfig();
  if (!cfg) throw new Error("Moolre is not configured");
  const r = await moolrePost(cfg, "/open/transact/status", { type: 1, idtype: "1", id: reference, accountnumber: cfg.account });
  const s = readMoolreStatus(r.payload, reference);
  return { ...s, ok: r.httpOk && s.paid, payload: r.payload };
}
