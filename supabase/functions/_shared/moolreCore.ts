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

/** Body for a one-payment Moolre link (Web POS page). Amount as "12.34"; the reference is ours (externalref). */
export function moolreLinkBody(input: { amount: number; reference: string; email: string; account: string; redirect?: string; callback?: string; metadata?: Record<string, unknown> }) {
  if (!Number.isFinite(input.amount) || input.amount < 0.1) throw new Error("Invalid Moolre payment amount");
  if (!input.reference || input.reference.length > 100 || !input.account) throw new Error("Invalid Moolre payment details");
  return {
    type: 1,
    amount: input.amount.toFixed(2),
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
