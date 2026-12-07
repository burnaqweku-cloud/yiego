import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

/* Where Paystack pays our money out (7 Dec 2026, owner: move every Paystack payout to a new MoMo number). Internal cron
   secret only. Every charge settles to the business subaccount (PAYSTACK_SUBACCOUNT), so its settlement account is
   where 100% of Paystack money goes.
   actions:
     current               the subaccount's payout account, name, share and schedule (read-only)
     banks                 Paystack's Ghana mobile-money codes (read-only)
     resolve {number, bank} the name a MoMo number is registered to (read-only)
     set {number, bank, confirm_name}  point the subaccount's payouts at that number; refused unless confirm_name is
                           exactly the name Paystack resolves for it right now */

const PS = "https://api.paystack.co";
// deno-lint-ignore no-explicit-any
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

Deno.serve(async (req) => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "phase1" } });
  const given = req.headers.get("x-yiego-internal-secret") ?? "";
  const { data: secret } = await db.from("internal_secrets").select("value").eq("key", "cron").maybeSingle();
  if (!secret?.value || given !== secret.value) return json({ error: "Forbidden" }, 403);
  const key = Deno.env.get("PAYSTACK_SECRET_KEY");
  const sub = Deno.env.get("PAYSTACK_SUBACCOUNT")?.trim() || null;
  if (!key) return json({ error: "PAYSTACK_SECRET_KEY is not configured" }, 500);
  const ps = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(`${PS}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000) });
    const b = await r.json().catch(() => null) as Rec | null;
    return { http: r.status, ok: r.ok && b?.status === true, message: b?.message ?? null, data: b?.data ?? null };
  };
  const view = (d: Rec | null) => d && ({ code: d.subaccount_code, business_name: d.business_name, settlement_bank: d.settlement_bank, bank_id: d.bank_id ?? d.bank ?? null, account_number: d.account_number, account_name: d.account_name ?? null, percentage_charge: d.percentage_charge, settlement_schedule: d.settlement_schedule, active: d.active, is_verified: d.is_verified ?? null, currency: d.currency });
  const body = await req.json().catch(() => ({})) as Rec;
  const action = String(body.action ?? "current");
  const number = String(body.number ?? "").replace(/\D/g, "");
  const bank = String(body.bank ?? "");
  try {
    if (action === "current") {
      if (!sub) return json({ subaccount: null });
      const r = await ps(`/subaccount/${encodeURIComponent(sub)}`);
      return json({ http: r.http, ok: r.ok, message: r.message, subaccount: view(r.data) });
    }
    if (action === "show") {
      // Read-only: one of OUR sub accounts (site_settings paystack_finance.subaccounts) with its payouts not yet
      // made and the last ones made.
      const code = String(body.code ?? "");
      const { data: set } = await db.from("site_settings").select("value").eq("key", "paystack_finance").maybeSingle();
      const ours = Array.isArray(set?.value?.subaccounts) ? set.value.subaccounts as string[] : [];
      if (!ours.includes(code)) return json({ error: "Not one of our sub accounts" }, 404);
      const r = await ps(`/subaccount/${encodeURIComponent(code)}`);
      const s = await ps(`/settlement?perPage=20&page=1&subaccount=${encodeURIComponent(code)}`);
      const money = (v: unknown) => Math.round(Number(v ?? 0)) / 100;
      const payouts = ((s.data ?? []) as Rec[]).map((x) => ({ id: x.id, status: x.status, date: x.settlement_date ?? null, gross: money(x.total_amount), fees: money(x.total_fees), net: money(x.effective_amount), created: x.createdAt ?? x.created_at ?? null }));
      return json({ subaccount: view(r.data), payouts_ok: s.ok, payouts });
    }
    if (action === "banks") {
      const r = await ps(`/bank?currency=GHS&type=mobile_money&perPage=100`);
      return json({ http: r.http, ok: r.ok, message: r.message, banks: ((r.data ?? []) as Rec[]).map((b) => ({ name: b.name, code: b.code, id: b.id, type: b.type })) });
    }
    if (action === "create") {
      // A new subaccount of its own for that number: 0% to the main account (100% settles there), automatic payouts.
      // Refused unless confirm_name is exactly the name Paystack resolves for the number right now.
      if (!/^0\d{9}$/.test(number) || !bank) return json({ error: "number (10 digits) and bank code required" }, 400);
      const r = await ps(`/bank/resolve?account_number=${number}&bank_code=${encodeURIComponent(bank)}`);
      const name = r.ok ? String(r.data?.account_name ?? "") : "";
      if (!name || String(body.confirm_name ?? "") !== name) return json({ error: "Name check failed: not created", resolved_name: name || null, message: r.message }, 409);
      const c = await ps(`/subaccount`, { method: "POST", body: JSON.stringify({ business_name: String(body.business_name ?? name).slice(0, 100), settlement_bank: bank, account_number: number, percentage_charge: 0, description: "DataYego payouts" }) });
      await db.from("audit_logs").insert({ actor_user_id: body.actor ?? null, action: "paystack_subaccount_created", target_type: "paystack_subaccount", before_value: null, after_value: { http: c.http, ok: c.ok, message: c.message, subaccount: view(c.data) }, reason: String(body.reason ?? "").slice(0, 300) || null });
      return json({ http: c.http, ok: c.ok, message: c.message, subaccount: view(c.data) });
    }
    if (action === "resolve" || action === "set") {
      if (!/^0\d{9}$/.test(number) || !bank) return json({ error: "number (10 digits) and bank code required" }, 400);
      const r = await ps(`/bank/resolve?account_number=${number}&bank_code=${encodeURIComponent(bank)}`);
      const name = r.ok ? String(r.data?.account_name ?? "") : "";
      if (action === "resolve") return json({ http: r.http, ok: r.ok, message: r.message, account_name: name || null });
      if (!sub) return json({ error: "No business subaccount configured" }, 409);
      if (!name || String(body.confirm_name ?? "") !== name) return json({ error: "Name check failed: not changed", resolved_name: name || null, message: r.message }, 409);
      const before = await ps(`/subaccount/${encodeURIComponent(sub)}`);
      const u = await ps(`/subaccount/${encodeURIComponent(sub)}`, { method: "PUT", body: JSON.stringify({ settlement_bank: bank, account_number: number }) });
      const after = await ps(`/subaccount/${encodeURIComponent(sub)}`);
      await db.from("audit_logs").insert({ actor_user_id: body.actor ?? null, action: "paystack_payout_account_changed", target_type: "paystack_subaccount", before_value: view(before.data), after_value: { update_http: u.http, update_ok: u.ok, update_message: u.message, now: view(after.data) }, reason: String(body.reason ?? "").slice(0, 300) || null });
      return json({ http: u.http, ok: u.ok, message: u.message, before: view(before.data), after: view(after.data) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }, 502);
  }
});
