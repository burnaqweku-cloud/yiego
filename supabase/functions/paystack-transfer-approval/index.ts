/* Paystack transfer approval link (17 Dec 2026). Paystack → Settings → Preferences → Transfer Approval → Approval URL.
   Before a transfer leaves the Paystack balance, Paystack POSTs the transfer's payload here and waits a few seconds:
   200 approves it, 400 rejects it. The decision is phase1.paystack_transfer_approve (only our withdrawals in flight,
   same reference, amount and recipient). Kept tiny on purpose (no libraries): a slow answer makes Paystack block it. */

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { approve: false });
  let payload: unknown = null;
  try { payload = JSON.parse(await req.text()); } catch { return reply(400, { approve: false, reason: "bad body" }); }
  // Paystack may wrap the transfer in { data: {...} }; read either shape.
  const p = (payload && typeof payload === "object" && "data" in (payload as Record<string, unknown>) && typeof (payload as Record<string, unknown>).data === "object"
    ? (payload as Record<string, unknown>).data : payload) as Record<string, unknown>;
  try {
    const r = await fetch(`${URL_}/rest/v1/rpc/paystack_transfer_approve`, {
      method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "Content-Profile": "phase1", "Accept-Profile": "phase1" },
      body: JSON.stringify({ p_payload: p ?? {} }),
      signal: AbortSignal.timeout(4000),
    });
    const d = await r.json().catch(() => null) as { approve?: boolean; reason?: string } | null;
    return d?.approve === true ? reply(200, { approve: true }) : reply(400, { approve: false, reason: d?.reason ?? "not approved" });
  } catch {
    return reply(400, { approve: false, reason: "check failed" });
  }
});
