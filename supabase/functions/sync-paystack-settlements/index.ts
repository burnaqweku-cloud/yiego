import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { requireCronSecret } from "../_shared/internal.ts";
import { getPaystackSecretKey } from "../_shared/paystack.ts";
import { paystackSettlementAccounts } from "../_shared/paystackAccounts.ts";

/* Pulls Paystack settlements (payouts to the bank) and books each successful
   one in the finance ledger with its gross / net / fee split. Paystack sends
   no webhook for settlements, so this runs on a schedule. Idempotent: a
   settlement already booked is left alone. Body may carry { "days": N }. */

interface Settlement {
  id: number; status: string; currency?: string;
  total_amount?: number; effective_amount?: number; total_fees?: number; total_processed?: number; deductions?: number;
  settlement_date?: string; settled_by?: string | null; created_at?: string; updated_at?: string;
}
const money = (subunit: number | undefined | null) => Math.round(Number(subunit ?? 0)) / 100;

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  try {
    const denied = await requireCronSecret(req, createSupabaseAdmin()); if (denied) return denied;
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const days = Math.min(Math.max(Number(body?.days ?? 45), 1), 365);
    const from = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

    // Read the main account and every subaccount of ours: older sales settle to the first, later ones to the
    // subaccount charges used at the time (the payout subaccount changed on 7 Dec 2026; the old one still pays out).
    const settlements: Settlement[] = [];
    for (const account of await paystackSettlementAccounts(createSupabaseAdmin())) {
      for (let page = 1; page <= 10; page += 1) {
        const res = await fetch(`https://api.paystack.co/settlement?perPage=50&page=${page}&from=${from}${account ? `&subaccount=${encodeURIComponent(account)}` : ""}`, { headers: { Authorization: `Bearer ${getPaystackSecretKey()}` } });
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.status) return jsonResponse({ error: payload?.message ?? `Paystack returned ${res.status}` }, { status: 502 });
        const list: Settlement[] = payload.data ?? [];
        for (const item of list) if (!settlements.some((x) => x.id === item.id)) settlements.push(item);
        const total = Number(payload.meta?.total ?? list.length);
        if (list.length < 50 || list.length === 0 || page * 50 >= total) break;
      }
    }
    const supabase = createSupabaseAdmin();
    // What we already hold, in one read. A settlement whose status and amounts haven't changed since last time, and
    // that is either booked already or not settled yet, needs nothing: skipping it saves ~9,000 database calls a day
    // (every run used to re-apply all 45 days of settlements one by one).
    const { data: known } = await supabase.from("paystack_settlements").select("id, status, gross, net, fees, entry_id").in("id", settlements.map((s) => s.id));
    const stored = new Map((known ?? []).map((k: { id: number; status: string; gross: number; net: number; fees: number; entry_id: string | null }) => [Number(k.id), k]));
    const results: unknown[] = [];
    let skipped = 0;
    for (const s of settlements) {
      const gross = money(s.total_amount);
      const fees = money(s.total_fees);
      const net = s.effective_amount != null ? money(s.effective_amount) : Math.round((gross - fees) * 100) / 100;
      const status = String(s.status ?? "").toLowerCase();
      const k = stored.get(Number(s.id));
      if (k && k.status === status && Number(k.gross) === gross && Number(k.net) === net && Number(k.fees) === fees && (k.entry_id || status !== "success")) { skipped += 1; continue; }
      const { data, error } = await supabase.rpc("finance_apply_paystack_settlement", {
        p_id: s.id, p_status: String(s.status ?? "").toLowerCase(), p_gross: gross, p_net: net, p_fees: fees,
        p_settlement_date: s.settlement_date ?? s.updated_at ?? s.created_at ?? null, p_raw: s,
      });
      results.push(error ? { id: s.id, action: "error", message: error.message } : data);
    }
    return jsonResponse({ from, fetched: settlements.length, unchanged: skipped, results });
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 });
  }
});
