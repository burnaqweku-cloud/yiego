import { useCallback, useEffect, useState } from "react";
import { paymentCharges, type OrdersProfit } from "@/lib/ordersProfit";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, ClipboardList, Clock3, Receipt, ShieldCheck, Store, TrendingUp, Users, Wallet } from "lucide-react";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AppStatsCard from "@/components/admin/AppStatsCard";
import { InlineAction, Money, Panel, Pill, Row, Rows, Segmented, Stat, StatGrid } from "@/components/admin/ui";
import SupplierBadge, { useFallbackOrigins } from "@/components/admin/SupplierBadge";
import PaymentBadge from "@/components/admin/PaymentBadge";
import { adminDatabase, formatAdminDate, readableStatus } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { settled } from "@/lib/settled";

/* Overview — the first screen of the day. Counts for the chosen period,
   money for the same period, what needs a human, and the latest orders. */

type Period = "today" | "7d" | "30d" | "all";
const PERIODS = [{ value: "today" as const, label: "Today" }, { value: "7d" as const, label: "7 days" }, { value: "30d" as const, label: "30 days" }, { value: "all" as const, label: "Since launch" }];
// Days are Ghana days (GMT, no daylight saving), whatever clock the admin's phone is on.
const since = (p: Period) => { if (p === "all") return "2026-09-12T00:00:00Z"; const d = new Date(); d.setUTCHours(0, 0, 0, 0); if (p !== "today") d.setUTCDate(d.getUTCDate() - (p === "7d" ? 7 : 30)); return d.toISOString(); };

interface OrderRow { id: string; order_reference: string; recipient_phone: string; amount: number; status: string; payment_status: string; admin_resolution_status: string | null; supplier_retry_after: string | null; created_at: string; paid_at?: string | null; payment_provider?: string | null; wallet_ledger_entry_id?: string | null; networks: { name: string } | null; data_products: { name: string } | null; suppliers: { code: string; name: string } | null }
interface Overview { period: { revenue: number; net: number; fee_income: number; gross_profit: number; order_profit: number; order_fee_income: number }; owed: { undelivered: number; undelivered_count: number }; cash: { supplier_float: Record<string, number> } }
// A database call is "thenable", not a real Promise (no .catch()): PromiseLike says so, and lib/settled gives a call its fallback.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown }> };
const statusTone = (s: string) => s === "delivered" ? "good" : s.startsWith("failed") ? "bad" : s === "processing" || s === "pending_supplier" ? "warn" : "muted";

export default function Admin() {
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>("today");
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const origins = useFallbackOrigins(orders);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [orderProfit, setOrderProfit] = useState<OrdersProfit | null>(null);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [suppliers, setSuppliers] = useState<{ code: string; name: string; balance: number | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [profitLoading, setProfitLoading] = useState(true);

  // Each part falls back to "nothing" on its own, and the profit figure loads beside the rest, not in front of it:
  // the counts and the latest orders never wait for it, and a problem in one call cannot leave the page on dashes.
  const load = useCallback(async () => {
    const none = { data: null };
    setProfitLoading(true);
    // The same strict figure the Orders page shows: after agents and what Paystack or Kora took.
    void settled(db().rpc("admin_orders_profit", { p_from: since(period), p_to: null, p_source: "all" }), none)
      .then((op) => { setOrderProfit((op.data as OrdersProfit | null) ?? null); setProfitLoading(false); });
    const [o, ov, su, c] = await Promise.all([
      settled<{ data: OrderRow[] | null }>(db().from("orders").select("id, order_reference, recipient_phone, amount, status, payment_status, admin_resolution_status, supplier_retry_after, created_at, paid_at, payment_provider, wallet_ledger_entry_id, networks(name), data_products(name), suppliers(code, name)").gte("created_at", since(period)).order("created_at", { ascending: false }).limit(50), none),
      settled(db().rpc("finance_overview", { p_from: since(period), p_to: null }), none),
      settled<{ data: { code: string; name: string; balance: number | null }[] | null }>(db().from("suppliers").select("code, name, balance").neq("status", "disabled").order("display_order"), none),
      settled(db().rpc("admin_overview_counts", { p_from: since(period) }), none),
    ]);
    setOrders(o.data ?? []); setOverview((ov.data as Overview) ?? null); setSuppliers(su.data ?? []); setCounts((c.data as Record<string, number>) ?? null); setLoading(false);
  }, [period]);
  useEffect(() => { void load(); }, [load]);

  // Counts come from the database (same definitions as the Orders page), never from a capped row list.
  const n = (k: string) => Number(counts?.[k] ?? 0);
  const paidCount = n("paid"); const delivered = n("delivered"); const inFlightCount = n("in_flight"); const cooldown = n("cooldown");
  const verification = n("verification"); const wrongNetwork = n("wrong_network"); const failed = n("failed");
  const rate = paidCount ? Math.round((delivered / paidCount) * 100) : 0;
  const p = overview?.period;

  return (
    <div className="space-y-5">
      <AdminPageHeader title="Overview" description="Orders, money and anything that needs a hand." action={<div className="w-[240px] sm:w-[320px]"><Segmented<Period> value={period} onChange={setPeriod} options={PERIODS} /></div>} />

      <StatGrid>
        <Stat loading={loading} label="Paid orders" value={paidCount} note={`${rate}% delivered`} icon={ClipboardList} to="/admin/orders" />
        <Stat loading={loading} label="Delivered" value={delivered} icon={CheckCircle2} tone="good" />
        <Stat loading={loading} label="In progress" value={inFlightCount} note={cooldown ? `${cooldown} waiting on supplier cooldown` : "with the supplier"} icon={Clock3} tone={inFlightCount ? "warn" : "default"} to="/admin/orders?status=pending" />
        <Stat loading={loading} label="Needs a human" value={failed + verification + wrongNetwork} note={`${failed} failed · ${verification} MTN verification${wrongNetwork ? ` · ${wrongNetwork} wrong network` : ""}`} icon={AlertTriangle} tone={failed ? "bad" : verification ? "warn" : "default"} to="/admin/orders?status=failed" />
        <Stat loading={loading} label="Revenue" value={<Money value={p?.revenue} />} note="delivered bundles" icon={TrendingUp} to="/admin/finance" />
        <Stat loading={profitLoading} label="Order profit" value={<Money value={orderProfit ? Number(orderProfit.profit) : undefined} tone="good" />} note={orderProfit ? `delivered orders only · after agents and ${formatGHS(paymentCharges(orderProfit))} payment charges · overall on Finance` : "delivered orders only · overall on Finance"} icon={Receipt} tone="good" to="/admin/finance" />
      </StatGrid>

      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Latest orders" icon={ClipboardList} action={<InlineAction to="/admin/orders">View all</InlineAction>}>
          <Rows empty="No orders in this period.">
            {orders.slice(0, 8).map((x) => (
              <Row key={x.order_reference} onClick={() => navigate(`/admin/orders?q=${x.order_reference}`)}
                primary={<span className="inline-flex items-center gap-1.5"><SupplierBadge supplier={x.suppliers} from={origins[x.id]} /><span className="font-mono text-[13px]">{x.order_reference}</span><PaymentBadge order={x} /></span>}
                secondary={`${x.recipient_phone} · ${x.networks?.name ?? ""} ${x.data_products?.name ?? ""} · ${formatAdminDate(x.created_at)}`}
                right={formatGHS(Number(x.amount))}
                rightNote={<Pill tone={statusTone(x.status)}>{x.admin_resolution_status === "awaiting_verification" ? "Awaiting verification" : x.supplier_retry_after ? "Cooldown" : readableStatus(x.status)}</Pill>} />
            ))}
          </Rows>
        </Panel>

        <div className="space-y-5">
          <Panel title="Supplier float" icon={Store} action={<InlineAction to="/admin/finance">Finance</InlineAction>}>
            <StatGrid>
              {suppliers.map((s) => <Stat key={s.code} loading={loading} label={s.name} value={s.balance == null ? "—" : <Money value={s.balance} tone={Number(s.balance) < 100 ? "bad" : "default"} />} note={Number(s.balance) < 100 ? "low — top up soon" : "live balance"} tone={Number(s.balance) < 100 ? "bad" : "default"} />)}
            </StatGrid>
          </Panel>
          <Panel title="Owed to customers" icon={Wallet}>
            <StatGrid>
              <Stat loading={loading} label="Paid, not delivered" value={<Money value={overview?.owed.undelivered} />} note={`${overview?.owed.undelivered_count ?? 0} orders`} icon={ShieldCheck} tone={Number(overview?.owed.undelivered_count) > 0 ? "warn" : "default"} to="/admin/orders" />
              <Stat loading={loading} label="Customers" value="→" note="all users" icon={Users} to="/admin/users" />
            </StatGrid>
          </Panel>
        </div>
      </div>
      <AppStatsCard />
    </div>
  );
}
