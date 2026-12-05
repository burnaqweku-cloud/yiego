import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { initializePaystackTransaction, makePaystackReference } from "../_shared/paystack.ts";
import { paystackFee, paystackTotal } from "../_shared/fees.ts";
import { moolreFirst } from "../_shared/moolreFirst.ts";

/* Buy a domain through DataYego (registered by hand for now).
   { action: "check", domain } -> available? price?     { action: "pay", domain } -> payment link
   (Source taken from the deployed v11 on 5 Dec 2026; it was not in the repo before.) Since 5 Dec 2026 Moolre takes the
   payment when its switch is on for the payer (moolreFirst); Paystack otherwise, or when Moolre gives no link. A Paystack
   payment is marked paid by the zz_payment_events_domain_trg trigger; a Moolre one by moolre-webhook -> phase1.moolre_settle
   -> moolre_domain_paid. */
const norm = (d: string) => d.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").replace(/\/.*$/, "");
async function available(domain: string): Promise<boolean | null> {
  try { const r = await fetch(`https://rdap.org/domain/${domain}`, { headers: { accept: "application/rdap+json" }, redirect: "follow" }); if (r.status === 404) return true; if (r.ok) return false; return null; } catch { return null; }
}
Deno.serve(async (req) => {
  const options = handleOptions(req); if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });
  try {
    const supabase = createSupabaseAdmin();
    const body = await req.json().catch(() => ({}));
    const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) return jsonResponse({ error: "Authentication required" }, { status: 401 });
    const { data: auth } = await supabase.auth.getUser(token);
    if (!auth?.user?.email) return jsonResponse({ error: "Invalid session" }, { status: 401 });
    const { data: agent } = await supabase.from("agents").select("id, slug, status, custom_domain").eq("user_id", auth.user.id).maybeSingle();
    if (!agent || agent.status !== "active") return jsonResponse({ error: "Not an active agent" }, { status: 403 });
    const domain = norm(String(body.domain ?? ""));
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.[a-z]+$/.test(domain)) return jsonResponse({ error: "Enter a name like mystore.com" }, { status: 400 });
    const tld = domain.split(".")[1];
    const { data: tp } = await supabase.from("domain_tld_prices").select("tld, price").eq("tld", tld).eq("is_active", true).maybeSingle();
    if (!tp) return jsonResponse({ error: "We only sell .com and .shop for now." }, { status: 400 });
    const av = await available(domain);
    if (body.action === "check") return jsonResponse({ domain, tld, price: Number(tp.price), available: av });
    if (body.action === "pay") {
      if (agent.custom_domain) return jsonResponse({ error: "Your store already has a domain. Disconnect it first." }, { status: 409 });
      if (av === false) return jsonResponse({ error: "That domain is already taken." }, { status: 409 });
      const { data: order, error: oErr } = await supabase.rpc("start_domain_order", { p_agent: agent.id, p_domain: domain });
      if (oErr) return jsonResponse({ error: oErr.message.includes("already") ? "That domain is already being handled for another store." : oErr.message.replace(/_/g, " ") }, { status: 400 });
      const base = Number(order.price); const fee = paystackFee(base); const charge = paystackTotal(base);
      const reference = makePaystackReference("YGDOMAIN");
      const site = (Deno.env.get("SITE_URL") ?? "https://datayego.com").replace(/\/$/, "");
      const moolre = await moolreFirst({ payerUserId: auth.user.id, amount: charge, reference, email: auth.user.email, redirect: `${site}/agent/domain?paid=1` });
      let url = moolre; let accessCode: string | null = null;
      if (!url) {
        const init = await initializePaystackTransaction({ email: auth.user.email, amount: charge, reference, currency: "GHS", callbackUrl: `${site}/agent/domain?paid=1`, metadata: { purpose: "domain_purchase", domainOrderId: order.id, agentId: agent.id, domain, baseAmount: base, fee } });
        if (!init.ok || !init.payload?.status) return jsonResponse({ error: init.payload?.message ?? "Could not start payment" }, { status: 502 });
        url = init.payload.data.authorization_url; accessCode = init.payload.data.access_code ?? null;
      }
      const { data: intent, error } = await supabase.from("payment_intents").insert({ provider: moolre ? "moolre" : "paystack", purpose: "domain_purchase", status: "pending", user_id: auth.user.id, amount: charge, currency: "GHS", provider_reference: reference, authorization_url: url, metadata: { accessCode, domainOrderId: order.id, domain, baseAmount: base, feeAmount: fee } }).select("id").single();
      if (error) return jsonResponse({ error: error.message }, { status: 500 });
      await supabase.from("domain_orders").update({ intent_id: intent.id }).eq("id", order.id);
      return jsonResponse({ authorizationUrl: url, amount: charge, base, fee, domain, reference });
    }
    return jsonResponse({ error: "Unsupported action" }, { status: 400 });
  } catch (e) { return jsonResponse({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 }); }
});
