import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

/* Read-only look at Kora's GHS balance and balance history (9 Dec 2026: checking two GH₵20 agent payouts the owner
   made on 8 Dec that never showed in Kora's dashboard). Internal cron secret only. Changes nothing.
   10 Dec 2026: `charges` (up to 30 of our Kora references) asks Kora what happened to each checkout (owner: did the
   customer start paying or only open the page?). Only the status fields come back, never the customer's details. */
Deno.serve(async (req) => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "phase1" } });
  const given = req.headers.get("x-yiego-internal-secret") ?? "";
  const { data: secret } = await db.from("internal_secrets").select("value").eq("key", "cron").maybeSingle();
  if (!secret?.value || given !== secret.value) return json({ error: "Forbidden" }, 403);
  const key = Deno.env.get("KORA_SECRET_KEY")?.trim();
  if (!key) return json({ error: "Kora not configured" }, 500);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const k = async (path: string) => {
    const r = await fetch(`https://api.korapay.com/merchant/api/v1${path}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
    return { http: r.status, body: await r.json().catch(() => null) };
  };
  const from = String(body.from ?? new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10));
  const [bal, hist, payouts] = await Promise.all([
    k("/balances"),
    k(`/balances/history?currency=GHS&limit=50&date_from=${from}`),
    body.reference ? k(`/transactions/${encodeURIComponent(String(body.reference))}`) : Promise.resolve(null),
  ]);
  const refs = Array.isArray(body.charges) ? (body.charges as unknown[]).map(String).filter((r) => /^[A-Za-z0-9_-]{4,80}$/.test(r)).slice(0, 30) : [];
  const charges = await Promise.all(refs.map(async (ref) => {
    const r = await k(`/charges/${encodeURIComponent(ref)}`);
    const d = (r.body?.data ?? {}) as Record<string, unknown>;
    const pick = (key: string) => (d[key] === undefined ? undefined : d[key]);
    return {
      reference: ref, http: r.http, ok: r.body?.status ?? null, message: r.body?.message ?? null,
      status: pick("status"), amount: pick("amount"), amount_paid: pick("amount_paid"), fee: pick("fee"),
      payment_method: pick("payment_method") ?? pick("channel"), response: pick("response_message") ?? pick("message") ?? pick("failure_reason"),
      keys: Object.keys(d),
      // What Kora recorded for each try on its page: status and reason only (no phone numbers or names).
      attempts: Array.isArray(d.payment_attempts) ? (d.payment_attempts as Record<string, unknown>[]).slice(0, 10).map((a) => {
        const keep: Record<string, unknown> = {};
        for (const key of ["status", "message", "response_message", "failure_reason", "payment_method", "channel", "type", "created_at", "date_created", "processor_response"]) if (a?.[key] !== undefined) keep[key] = a[key];
        for (const [key, value] of Object.entries(a ?? {})) if (value && typeof value === "object" && !Array.isArray(value)) keep[`${key}_keys`] = Object.keys(value as Record<string, unknown>);
        const mm = (a?.mobile_money ?? a?.mobileMoney) as Record<string, unknown> | undefined;
        if (mm && typeof mm === "object") { for (const key of ["provider", "network", "status", "message"]) if (mm[key] !== undefined) keep[`mobile_money_${key}`] = mm[key]; }
        keep.keys = Object.keys(a ?? {});
        return keep;
      }) : null,
    };
  }));
  return json({ balances: bal.body?.data ?? bal, history: hist.body?.data ?? hist, lookup: payouts?.body ?? null, charges });
});
