/* Paystack transfer approval link (17 Dec 2026). Paystack → Settings → Preferences → Transfer Approval → Approval URL.
   Before a transfer leaves the Paystack balance, Paystack POSTs the transfer's payload here and waits a few seconds:
   200 approves it, 400 rejects it. The decision is phase1.paystack_transfer_approve (only our withdrawals in flight,
   same reference, amount and recipient). Kept tiny on purpose (no libraries): a slow answer makes Paystack block it. */

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { approve: false });
  const text = await req.text().catch(() => "");
  let payload: unknown = null;
  // JSON, else a form body read into an object, so the database still sees (and logs) what came.
  try { payload = JSON.parse(text); } catch { payload = { form: Object.fromEntries(new URLSearchParams(text)) }; }
  // The whole request goes to the database, which finds the transfer wherever it sits and keeps the request
  // (17 Dec 2026: the first real request had no top-level or data.reference and was refused).
  try {
    const r = await fetch(`${URL_}/rest/v1/rpc/paystack_transfer_approve`, {
      method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "Content-Profile": "phase1", "Accept-Profile": "phase1" },
      body: JSON.stringify({ p_payload: payload ?? {} }),
      signal: AbortSignal.timeout(4000),
    });
    const d = await r.json().catch(() => null) as { approve?: boolean; reason?: string } | null;
    return d?.approve === true ? reply(200, { approve: true }) : reply(400, { approve: false, reason: d?.reason ?? "not approved" });
  } catch {
    return reply(400, { approve: false, reason: "check failed" });
  }
});
