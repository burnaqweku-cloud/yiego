/* Starts a payment through Moolre, for the payments phase1.moolre_on_for() lets through (site_settings 'moolre':
   off | split (by amount, 20 Dec 2026) | master | admins | everyone; the site asks phase1.my_moolre_checkout() before choosing this function).
     { action: "order", orderReference }   pay a signed-in buyer's prepared data order (as order-payment-action pay_paystack)
     { action: "deposit", amount }         wallet top-up (as create-wallet-deposit)
     { action: "status", reference }       the payer's own Moolre payment: asks Moolre and settles it if it was paid
   Everyone the switch lets in pays here, agents' stores included (owner, 5 Dec 2026: "just like it is with Paystack";
   a store buyer comes back to the store's own address). Anyone the switch leaves out is handed on unchanged, with
   their own sign-in, to the usual function (order-payment-action / create-wallet-deposit).
   If Moolre does not hand back a payment link, the payment is marked failed and the buyer goes the usual way too.
   The customer pays our price plus the same 4% fee as Paystack. Our payment record is written before the link is
   made, so a payment can never arrive without one. Paid is decided only by Moolre's own answer (moolre-webhook or the
   status action), and settled once by phase1.moolre_settle. */
import { corsHeaders, handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { paystackFee, paystackTotal } from "../_shared/fees.ts";
import { maintenanceError } from "../_shared/maintenance.ts";
import { checkMoolrePayment, createMoolreLink } from "../_shared/moolre.ts";
import { moolreReceived } from "../_shared/moolreCore.ts";

const SITE = () => (Deno.env.get("SITE_URL") ?? Deno.env.get("APP_URL") ?? "https://datayego.com").replace(/\/$/, "");
const CALLBACK = () => `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "")}/functions/v1/moolre-webhook`;
const newRef = (prefix: string) => `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`.toUpperCase();

/** Hands the request to the usual payment function with the buyer's own sign-in and returns its answer as it is. */
async function passOn(fn: "order-payment-action" | "create-wallet-deposit", token: string, body: Record<string, unknown>): Promise<Response> {
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const r = await fetch(`${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "")}/functions/v1/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(anon ? { apikey: anon } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(55_000),
  });
  return new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });
  try {
    const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) return jsonResponse({ error: "Authentication required" }, { status: 401 });
    const supabase = createSupabaseAdmin();
    const { data: auth, error: authError } = await supabase.auth.getUser(token);
    if (authError || !auth.user) return jsonResponse({ error: "Invalid session" }, { status: 401 });
    const user = auth.user;
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "status") {
      const reference = String(body.reference ?? "").trim();
      if (!reference || reference.length > 100) return jsonResponse({ error: "A valid payment reference is required" }, { status: 400 });
      const { data: intent } = await supabase.from("payment_intents").select("id, status, purpose, amount, wallet_id, order_id, user_id").eq("provider", "moolre").eq("provider_reference", reference).maybeSingle();
      if (!intent || intent.user_id !== user.id) return jsonResponse({ error: "Payment not found" }, { status: 404 });
      let status = String(intent.status);
      if (status === "pending" || status === "created") {
        const check = await checkMoolrePayment(reference);
        if (check.ok) {
          const { data: settled, error } = await supabase.rpc("moolre_settle", { p_reference: reference, p_amount: check.amount, p_value: moolreReceived(check.payload), p_txid: check.transactionId, p_source: "reconcile" });
          if (error) return jsonResponse({ error: "We couldn't confirm this payment yet. Please refresh in a minute." }, { status: 500 });
          status = ["settled", "already_settled"].includes(String(settled?.status)) ? "succeeded" : "pending";
        } else if (check.state === "failed") status = "failed";
      }
      let balance: number | null = null;
      if (intent.purpose === "wallet_deposit" && intent.wallet_id) {
        const { data: w } = await supabase.from("wallets").select("balance").eq("id", intent.wallet_id).maybeSingle();
        balance = w ? Number(w.balance) : null;
      }
      return jsonResponse({ status: status === "succeeded" ? "success" : status === "failed" ? "failed" : "pending", purpose: intent.purpose, amount: Number(intent.amount), balance, reference });
    }

    if (action !== "order" && action !== "deposit") return jsonResponse({ error: "Unsupported action" }, { status: 400 });
    const unavailable = await maintenanceError(supabase, user.id, token);
    if (unavailable) return jsonResponse({ error: unavailable, code: "maintenance_active" }, { status: 503 });
    // "Split" mode (20 Dec 2026) decides by the amount, so each branch asks once it knows what it will charge.
    const moolreTakes = async (charge: number) => (await supabase.rpc("moolre_on_for", { p_user: user.id, p_amount: charge })).data === true;
    const usual = () => action === "order"
      ? passOn("order-payment-action", token, { action: "pay_paystack", orderReference: body.orderReference })
      : passOn("create-wallet-deposit", token, { amount: body.amount });
    /** A store's own address (phase1.store_address), as https://…, or null. */
    const storeHome = async (agentId: string): Promise<string | null> => {
      const { data: addr } = await supabase.rpc("store_address", { p_agent: agentId });
      const a = typeof addr === "string" ? addr.trim().toLowerCase() : "";
      return /^[a-z0-9.-]+\.[a-z]{2,}(\/s\/[a-z0-9-]+)?$/.test(a) ? `https://${a}` : null;
    };
    const email = user.email || "stores@datayego.com";

    if (action === "order") {
      await supabase.rpc("close_expired_unpaid_orders");
      const orderReference = String(body.orderReference ?? "").trim().toUpperCase();
      if (!orderReference) return jsonResponse({ error: "Order ID is required" }, { status: 400 });
      const { data: order } = await supabase.from("orders").select("id, order_reference, user_id, agent_id, recipient_phone, amount, currency, status, payment_status, payment_expires_at, is_open").eq("order_reference", orderReference).maybeSingle();
      if (!order) return jsonResponse({ error: "Order not found" }, { status: 404 });
      if (order.user_id !== user.id) return jsonResponse({ error: "This order is not available for payment" }, { status: 403 });
      if (order.payment_status === "succeeded") return jsonResponse({ error: "This order has already been paid" }, { status: 409 });
      if (!order.is_open || (order.payment_expires_at && new Date(order.payment_expires_at).getTime() <= Date.now())) return jsonResponse({ error: "This order has expired or is closed" }, { status: 410 });

      const baseAmount = Number(order.amount);
      const feeAmount = paystackFee(baseAmount);
      const chargeAmount = paystackTotal(baseAmount);
      if (!(await moolreTakes(chargeAmount))) return await usual();
      const reference = newRef("YGMO");
      // Back to where they bought: an agent's own buy to the dashboard, a store buyer to the store, everyone else to us.
      let redirect = `${SITE()}/payment/success?reference=${encodeURIComponent(orderReference)}&type=order&gw=moolre&pay=${encodeURIComponent(reference)}`;
      if (order.agent_id) {
        const { data: own } = await supabase.from("agents").select("id").eq("id", order.agent_id).eq("user_id", user.id).maybeSingle();
        const home = own ? null : await storeHome(order.agent_id);
        redirect = own ? `${SITE()}/agent/orders` : home ? `${home}/success?reference=${encodeURIComponent(orderReference)}` : redirect;
      }
      const { data: intent, error: intentError } = await supabase.from("payment_intents").insert({ provider: "moolre", purpose: "guest_data_purchase", status: "pending", user_id: user.id, order_id: order.id, amount: chargeAmount, currency: "GHS", provider_reference: reference, metadata: { gateway: "moolre", orderReference, checkoutType: "prepared_order", baseAmount, feeAmount } }).select("id").single();
      if (intentError || !intent) return jsonResponse({ error: "Could not start the payment" }, { status: 500 });
      const link = await createMoolreLink({ amount: chargeAmount, reference, email, redirect, callback: CALLBACK() }).catch(() => null);
      if (!link?.ok || !link.link) {
        await supabase.from("payment_intents").update({ status: "failed", metadata: { gateway: "moolre", orderReference, checkoutType: "prepared_order", baseAmount, feeAmount, linkError: link?.code ?? "no_answer" } }).eq("id", intent.id);
        return await usual(); // Moolre did not give a link: pay the usual way instead of failing
      }
      await supabase.from("payment_intents").update({ authorization_url: link.link }).eq("id", intent.id);
      await supabase.from("orders").update({ payment_arrangement: "self", selected_payment_method: "paystack", payment_provider: "moolre", paystack_reference: reference, updated_at: new Date().toISOString() }).eq("id", order.id);
      await supabase.from("order_events").insert({ order_id: order.id, event_type: "payment.initialized", from_status: order.status, to_status: order.status, message: "Moolre payment started", metadata: { provider: "moolre", reference, amount: chargeAmount }, created_by: user.id });
      return jsonResponse({ status: "success", data: { authorizationUrl: link.link, gateway: "moolre", paymentReference: reference, orderReference } });
    }

    // Wallet top-up: the wallet is credited the amount asked for; the 4% fee is paid on top.
    const amount = Math.round(Number(body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 1) return jsonResponse({ error: "Deposit amount must be at least GH₵1" }, { status: 400 });
    if (!(await moolreTakes(paystackTotal(amount)))) return await usual();
    const { data: wallet } = await supabase.from("wallets").select("id").eq("user_id", user.id).maybeSingle();
    if (!wallet) return jsonResponse({ error: "Wallet not found" }, { status: 404 });
    const reference = newRef("YGDEPMO");
    let redirect = `${SITE()}/payment/success?reference=${encodeURIComponent(reference)}&type=deposit&gw=moolre`;
    // A store's own customer comes back to the store's account page, as with Paystack.
    const { data: prof } = await supabase.from("profiles").select("home_store_id").eq("id", user.id).maybeSingle();
    if (prof?.home_store_id) { const home = await storeHome(prof.home_store_id); if (home) redirect = `${home}/account?deposit=${encodeURIComponent(reference)}`; }
    const feeAmount = paystackFee(amount);
    const chargeAmount = paystackTotal(amount);
    const { data: intent, error: intentError } = await supabase.from("payment_intents").insert({ provider: "moolre", purpose: "wallet_deposit", status: "pending", user_id: user.id, wallet_id: wallet.id, amount, currency: "GHS", provider_reference: reference, metadata: { gateway: "moolre", callbackUrl: redirect, chargedAmount: chargeAmount, feeAmount } }).select("id").single();
    if (intentError || !intent) return jsonResponse({ error: "Could not start the payment" }, { status: 500 });
    const link = await createMoolreLink({ amount: chargeAmount, reference, email, redirect, callback: CALLBACK() }).catch(() => null);
    if (!link?.ok || !link.link) {
      await supabase.from("payment_intents").update({ status: "failed", metadata: { gateway: "moolre", callbackUrl: redirect, chargedAmount: chargeAmount, feeAmount, linkError: link?.code ?? "no_answer" } }).eq("id", intent.id);
      return await usual(); // Moolre did not give a link: pay the usual way instead of failing
    }
    await supabase.from("payment_intents").update({ authorization_url: link.link }).eq("id", intent.id);
    return jsonResponse({ status: "success", data: { authorizationUrl: link.link, reference, gateway: "moolre", chargedAmount: chargeAmount, feeAmount } });
  } catch (e) {
    return jsonResponse({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 });
  }
});
