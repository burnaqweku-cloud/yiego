/* Moolre → us. Set as the wallet's Callback URL in Moolre (API Information):
     https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/moolre-webhook
   Moolre signs each callback: X-Moolre-Signature "t=<unix>,v1=<hex HMAC-SHA256 of '<t>.<raw body>'>" keyed with the
   wallet's callback secret (Vault MOOLRE_CALLBACK_SECRET). An unsigned callback is accepted only if it carries the
   same secret in data.secret (Moolre's older way, dropped by them after 31 Mar 2027). Every accepted callback is kept
   in payment_events (provider moolre, without the secret), once per event and reference.

   A "paid" callback is never trusted on its own: Moolre is asked again by our reference (Payment Status) and only
   that answer counts. Step 1 (5 Dec 2026) stops there: no checkout uses Moolre yet, so nothing is credited or
   delivered from here. Answering non-2xx makes Moolre try again (up to 72 hours). */
import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { checkMoolrePayment, moolreConfig } from "../_shared/moolre.ts";
import { moolreEventName, sameText, storableMoolreCallback, verifyMoolreSignature } from "../_shared/moolreCore.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });

  try {
    const raw = await req.text();
    if (raw.length > 64_000) return jsonResponse({ error: "Too large" }, { status: 413 });
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(raw); } catch { return jsonResponse({ error: "Bad payload" }, { status: 400 }); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return jsonResponse({ error: "Bad payload" }, { status: 400 });

    const cfg = await moolreConfig();
    if (!cfg) return jsonResponse({ error: "Not configured" }, { status: 503 });
    const header = req.headers.get("x-moolre-signature");
    const data = (payload.data && typeof payload.data === "object" ? payload.data : {}) as Record<string, unknown>;
    const signed = header ? await verifyMoolreSignature(raw, header, cfg.callbackSecret) : false;
    const legacy = !header && typeof data.secret === "string" && sameText(data.secret, cfg.callbackSecret);
    if (!signed && !legacy) return jsonResponse({ error: "Invalid signature" }, { status: 401 });

    const event = moolreEventName(payload);
    const reference = typeof data.externalref === "string" && data.externalref ? data.externalref.slice(0, 120) : (event === "webhook.test" ? `test:${String(payload.event_id ?? Date.now())}`.slice(0, 120) : null);
    const supabase = createSupabaseAdmin();
    const { error: eventError } = await supabase.from("payment_events").upsert(
      { provider: "moolre", event_type: event, provider_reference: reference, payload: { ...storableMoolreCallback(payload), _signed: signed } },
      { onConflict: "provider,event_type,provider_reference" },
    );
    if (eventError) return jsonResponse({ error: "Payment event could not be saved" }, { status: 500 });

    if (event !== "payment.succeeded" || !reference) return jsonResponse({ received: true, settled: false });

    const check = await checkMoolrePayment(reference);
    if (!check.ok) return jsonResponse({ received: true, verified: false, state: check.state }, { status: check.state === "failed" || check.state === "not_found" ? 200 : 503 });

    const { data: intent } = await supabase.from("payment_intents").select("id, status").eq("provider", "moolre").eq("provider_reference", reference).maybeSingle();
    await supabase.from("payment_events").update({ processed_at: new Date().toISOString() }).eq("provider", "moolre").eq("event_type", event).eq("provider_reference", reference);
    return jsonResponse({ received: true, verified: true, amount: check.amount, settled: false, intent: intent ? intent.status : "none" });
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 });
  }
});
