/* Moolre: the parts that need no network or database, so they can be tested (src/lib/moolre.test.ts).
   Docs: https://docs.moolre.com (payment links: POST /embed/link; status: POST /open/transact/status;
   callbacks: X-Moolre-Signature "t=<unix>,v1=<hex>" = HMAC-SHA256 of "<t>.<raw body>" keyed with the wallet's
   callback secret). */

export const MOOLRE_API = "https://api.moolre.com";
/** A signature older or newer than this (seconds) is refused, as Moolre's docs ask. */
export const MOOLRE_SIGNATURE_WINDOW = 300;

export function parseMoolreSignature(header: string | null | undefined): { t: number; v1: string } | null {
  if (!header) return null;
  let t: number | null = null; let v1: string | null = null;
  for (const part of header.split(",")) {
    const [k, ...rest] = part.trim().split("="); const v = rest.join("=").trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) v1 = v.toLowerCase();
  }
  return t !== null && v1 !== null ? { t, v1 } : null;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True only for a callback Moolre signed with our secret within the last 5 minutes. `rawBody` must be the exact bytes received. */
export async function verifyMoolreSignature(rawBody: string, header: string | null | undefined, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const sig = parseMoolreSignature(header);
  if (!sig || !secret || Math.abs(nowSeconds - sig.t) > MOOLRE_SIGNATURE_WINDOW) return false;
  return sameText(await hmacHex(secret, `${sig.t}.${rawBody}`), sig.v1);
}

/** The signature header Moolre would send for this body (used by tests and by our own signed test call). */
export async function moolreSignatureHeader(rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${rawBody}`)}`;
}

/* Moolre adds its own fee on its payment page, on top of the link amount (6 Dec 2026: a GH₵4.26 link showed GH₵4.80 =
   4.26 + 0.50 fee + 0.04 network fee). Its fee is 1% with a minimum of GH₵0.50 and a maximum of GH₵10, plus a network
   fee of up to 1%, both worked out on the link amount and rounded to the pesewa. The owner wants the customer to pay
   only our price + 4%, as with Paystack, with Moolre's fee on our side: so the link asks for a little less (moolreAsk),
   and what the customer pays after Moolre adds its fee is our price, or a few pesewas less when the network fee is
   lower, never more. phase1.moolre_ask in the database is the same rule (settlement accepts the asked amount); keep
   the two in step (src/lib/moolre.test.ts lists values both must give). */

/** What the customer pays on Moolre's page for a link of `askPesewas` (network fee taken at its highest, 1%). */
export function moolreCustomerPesewas(askPesewas: number): number {
  const onePercent = Math.round(askPesewas / 100);
  return askPesewas + Math.min(1000, Math.max(50, onePercent)) + onePercent;
}

/** The link amount (GHS) that makes the customer pay at most `total` once Moolre adds its fee. Amounts too small to
 *  absorb the GH₵0.50 minimum (under GH₵0.10 would be left) are asked in full. */
export function moolreAsk(total: number): number {
  const t = Math.round(total * 100);
  if (!Number.isFinite(t) || t <= 0) return total;
  let x = Math.floor((t - 50) / 1.01);
  if (x > 5000) x = Math.floor(t / 1.02);
  if (x > 100000) x = Math.floor((t - 1000) / 1.01);
  x = Math.max(0, x);
  while (moolreCustomerPesewas(x + 1) <= t) x++;
  while (x > 0 && moolreCustomerPesewas(x) > t) x--;
  return x < 10 ? t / 100 : x / 100;
}

/** True when what Moolre says was paid is right for a payment of `charged`: the asked amount, or (links made before
 *  6 Dec 2026, which asked the full amount) the full amount. Within 2 pesewas, as everywhere else. */
export function moolrePaidMatches(paid: number, charged: number): boolean {
  if (!Number.isFinite(paid) || !Number.isFinite(charged)) return false;
  const p = Math.round(paid * 100);
  return Math.abs(p - Math.round(charged * 100)) <= 2 || Math.abs(p - Math.round(moolreAsk(charged) * 100)) <= 2;
}

/** Body for a one-payment Moolre link (Web POS page). `amount` is what the customer should pay in all (our price +
 *  4%); the link asks moolreAsk(amount). The reference is ours (externalref). */
export function moolreLinkBody(input: { amount: number; reference: string; email: string; account: string; redirect?: string; callback?: string; metadata?: Record<string, unknown> }) {
  if (!Number.isFinite(input.amount) || input.amount < 0.1) throw new Error("Invalid Moolre payment amount");
  if (!input.reference || input.reference.length > 100 || !input.account) throw new Error("Invalid Moolre payment details");
  return {
    type: 1,
    amount: moolreAsk(input.amount).toFixed(2),
    currency: "GHS",
    email: input.email,
    externalref: input.reference,
    reusable: "0",
    accountnumber: input.account,
    ...(input.redirect ? { redirect: input.redirect } : {}),
    ...(input.callback ? { callback: input.callback } : {}),
    ...(input.metadata && Object.keys(input.metadata).length ? { metadata: input.metadata } : {}),
  };
}

/** Only ever send a payer to Moolre's own https pages. */
export function safeMoolreLink(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && (u.hostname === "moolre.com" || u.hostname.endsWith(".moolre.com")) ? u.href : null;
  } catch { return null; }
}

export interface MoolreStatus { paid: boolean; state: "paid" | "pending" | "failed" | "not_found" | "unknown"; amount: number; transactionId: string | null }

/** Reads Moolre's Payment Status answer for OUR reference. Paid only when txstatus is 1 for exactly this reference
 *  with an amount above zero; codes Moolre lists as "unknown outcome" are pending, never failed. */
export function readMoolreStatus(payload: unknown, reference: string): MoolreStatus {
  const p = (payload ?? {}) as { status?: unknown; data?: Record<string, unknown> | null };
  const d = (p.data ?? {}) as Record<string, unknown>;
  const tx = Number(d.txstatus); const amount = Number(d.amount);
  const sameRef = String(d.externalref ?? "") === reference;
  const transactionId = d.transactionid != null && String(d.transactionid) !== "" ? String(d.transactionid) : null;
  if (tx === 1 && sameRef && Number.isFinite(amount) && amount > 0) return { paid: true, state: "paid", amount, transactionId };
  if (tx === 2 && sameRef) return { paid: false, state: "failed", amount: 0, transactionId };
  if (tx === 3) return { paid: false, state: "not_found", amount: 0, transactionId: null };
  if (tx === 0) return { paid: false, state: "pending", amount: 0, transactionId };
  return { paid: false, state: "unknown", amount: 0, transactionId: null };
}

/** A callback as it is kept in payment_events: everything Moolre sent except the (deprecated) secret it echoes back. */
export function storableMoolreCallback(payload: Record<string, unknown>): Record<string, unknown> {
  const data = payload.data && typeof payload.data === "object" ? { ...(payload.data as Record<string, unknown>) } : payload.data;
  if (data && typeof data === "object") delete (data as Record<string, unknown>).secret;
  return { ...payload, data };
}

/** The event name of a callback: Moolre's `event`, else worked out from its code (P01 paid, P02 failed). */
export function moolreEventName(payload: Record<string, unknown>): string {
  const e = String(payload.event ?? "").trim();
  if (/^[a-z_.]{1,60}$/.test(e)) return e;
  const code = String(payload.code ?? "");
  return code === "P01" ? "payment.succeeded" : code === "P02" ? "payment.failed" : "unknown";
}

/** What reached our wallet after Moolre's charge (`data.value` of a callback or status answer), or null when Moolre
 *  does not say. Never reads a missing value as 0: that would book the whole payment as Moolre's fee. */
export function moolreReceived(payload: unknown): number | null {
  const raw = (payload as { data?: { value?: unknown } } | null)?.data?.value;
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return null;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : null;
}
