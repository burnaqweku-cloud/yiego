/* DataSika number check (POST /api-eligibility) and webhook signing, per DataSika support's reply of 12 Dec 2026.

   Eligibility: every answer is HTTP 200 with status, eligible, can_order_now, enforced, message (+ sometimes
   check_state, retry_after_sec, captured). Branch ONLY on can_order_now. check_state "still_checking" is not a final
   no: DataSika keeps checking and sends number.ready / number.not_eligible / number.check_expired. enforced false means
   checking is not in force: never store that as a fact about the number. message is safe to show, never parse it.
   A number check never captures a number and never texts anyone. 429 number_checked_too_often / rate_limited carry
   retry_after. Asked WITHOUT product_id, a still-checking number is answered from DataSika's record (no live check).

   Webhooks: X-DataSika-Signature = hex HMAC-SHA256 of the raw body, keyed with the whole whsec_ secret. */

const DEFAULT_BASE_URL = "https://nrsfvhztpzwkadwciizp.supabase.co/functions/v1";

export interface Eligibility {
  ok: boolean;
  httpStatus: number;
  status: string;
  canOrderNow: boolean;
  eligible: boolean | null;
  enforced: boolean | null;
  checkState: string | null;
  retryAfterSec: number | null;
  message: string | null;
  /** Why the call failed (network error name and text); only set when nothing came back. */
  detail?: string | null;
}

export function localPhone(phone: unknown): string {
  const d = String(phone ?? "").replace(/\D/g, "");
  if (d.startsWith("233") && d.length === 12) return `0${d.slice(3)}`;
  if (d.length === 9) return `0${d}`;
  return d;
}

export async function checkEligibility(recipient: string, timeoutMs = 15_000): Promise<Eligibility> {
  const apiKey = Deno.env.get("DATASIKA_API_KEY");
  if (!apiKey) throw new Error("DATASIKA_API_KEY is not configured");
  const base = (Deno.env.get("DATASIKA_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/api-eligibility`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ recipient, service: "data_bundles" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return { ok: false, httpStatus: 0, status: "no_answer", canOrderNow: false, eligible: null, enforced: null, checkState: null, retryAfterSec: 30, message: null, detail: detail.slice(0, 160) };
  }
  // deno-lint-ignore no-explicit-any
  const p = (await res.json().catch(() => null)) as any;
  if (!res.ok || !p || typeof p !== "object" || typeof p.status !== "string") {
    const after = Number(p?.retry_after ?? p?.retry_after_sec);
    return { ok: false, httpStatus: res.status, status: String(p?.error ?? "error").slice(0, 60), canOrderNow: false, eligible: null, enforced: null, checkState: null, retryAfterSec: Number.isFinite(after) && after > 0 ? after : null, message: null };
  }
  const after = Number(p.retry_after_sec);
  return {
    ok: true,
    httpStatus: res.status,
    status: p.status.slice(0, 40),
    canOrderNow: p.can_order_now === true,
    eligible: typeof p.eligible === "boolean" ? p.eligible : null,
    enforced: typeof p.enforced === "boolean" ? p.enforced : null,
    checkState: typeof p.check_state === "string" ? p.check_state.slice(0, 40) : null,
    retryAfterSec: Number.isFinite(after) && after > 0 ? after : null,
    message: typeof p.message === "string" ? p.message.slice(0, 500) : null,
  };
}

/** Keeps DataSika's answer for the number. Not kept: failed calls, and answers given while checking is not in force. */
// deno-lint-ignore no-explicit-any
export async function saveEligibility(db: any, msisdn: string, e: Eligibility, source: string) {
  if (!e.ok || e.enforced === false || !/^0\d{9}$/.test(msisdn)) return;
  await db.from("datasika_number_checks").upsert({
    msisdn, status: e.status, can_order_now: e.canOrderNow, eligible: e.eligible, enforced: e.enforced,
    check_state: e.checkState, message: e.message, retry_after_sec: e.retryAfterSec, source, checked_at: new Date().toISOString(),
  });
}

export async function hmacHex(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Runs `work` over `items`, at most `limit` at a time. */
export async function eachLimited<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const item = items[next++]; await work(item); }
  });
  await Promise.all(runners);
}
