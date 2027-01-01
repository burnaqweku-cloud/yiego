import { useEffect, useMemo, useState } from "react";
import { Download, Phone, Users } from "lucide-react";
import { p1, useAgent } from "@/components/agent/AgentShell";
import { formatGHS } from "@/lib/format";
import { csvText } from "@/lib/csv";

/* The agent's customers: accounts created on their store and signed-in buyers through it. Their store only. */
/* Their customers' numbers to download (1 Jan 2027, owner): everyone who bought from this store or from this agent's
   dashboard, one row per number. The server picks the rows by the agent's own orders only (agent_customer_numbers). */
interface N { phone: string; orders: number; last_order: string }
interface C { id: string; name: string | null; email: string | null; phone: string | null; joined: string; owned: boolean; orders: number; spent: number; last_order: string | null }
export default function AgentCustomers() {
  const { agent } = useAgent();
  const [rows, setRows] = useState<C[] | null>(null); const [q, setQ] = useState("");
  const [nums, setNums] = useState<N[] | null>(null);
  useEffect(() => { void p1().rpc("agent_customers", {}).then(({ data }) => setRows((data as C[]) ?? [])); }, []);
  useEffect(() => { void p1().rpc("agent_customer_numbers", {}).then(({ data }) => setNums((data as N[]) ?? [])); }, []);
  const downloadNumbers = () => {
    if (!nums?.length) return;
    const csv = csvText([["Number", "Orders", "Last order"], ...nums.map((n) => [n.phone, n.orders, new Date(n.last_order).toLocaleDateString("en-GB")])]);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `${agent.slug}-customer-numbers-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const visible = useMemo(() => (rows ?? []).filter((c) => !q.trim() || [c.name, c.email, c.phone].some((v) => (v ?? "").toLowerCase().includes(q.trim().toLowerCase()))), [rows, q]);
  const d = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—";
  return (
    <div className="space-y-5">
      <div><p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-primary-glow">Customers</p><h1 className="font-display text-[24px] font-semibold text-foreground">People who buy from {agent.store_name}</h1><p className="mt-1 text-[13px] text-muted-foreground">Accounts created on your store, and anyone who bought while signed in.</p></div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="onyx-panel rounded-2xl py-3"><p className="text-[18px] font-semibold tabular-nums text-foreground">{rows?.length ?? "…"}</p><p className="text-[11px] text-faint-foreground">Customers</p></div>
        <div className="onyx-panel rounded-2xl py-3"><p className="text-[18px] font-semibold tabular-nums text-foreground">{rows ? rows.filter((c) => c.owned).length : "…"}</p><p className="text-[11px] text-faint-foreground">Signed up here</p></div>
        <div className="onyx-panel rounded-2xl py-3"><p className="text-[18px] font-semibold tabular-nums text-primary-glow">{rows ? formatGHS(rows.reduce((s, c) => s + Number(c.spent), 0)) : "…"}</p><p className="text-[11px] text-faint-foreground">Spent, delivered</p></div>
      </div>
      <section className="onyx-panel rounded-[22px] p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary-glow"><Phone size={18} /></span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold text-foreground">Your customers' numbers</p>
            <p className="mt-0.5 text-[12.5px] leading-5 text-muted-foreground">{nums === null ? "Counting…" : `${nums.length} ${nums.length === 1 ? "number" : "numbers"}`} from everyone who bought from your store or from your dashboard. Only your own customers.</p>
          </div>
        </div>
        <button type="button" onClick={downloadNumbers} disabled={!nums?.length} className="onyx-btn-primary mt-3 flex w-full items-center justify-center gap-2 px-4 py-2.5 text-[13.5px] disabled:opacity-50"><Download size={15} />Download numbers</button>
        <p className="mt-2 text-[11.5px] leading-5 text-faint-foreground">Add them to a WhatsApp broadcast list or your SMS app to tell your customers about offers.</p>
      </section>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by name, email or phone" className="onyx-field w-full" />
      <section className="onyx-panel rounded-[22px] p-4">
        {rows === null ? <p className="text-[13px] text-muted-foreground">Loading…</p> : visible.length === 0 ? <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Users size={15} />No customers yet. Share your store link and they'll appear here.</p> : (
          <ul className="divide-y divide-white/[0.06]">{visible.map((c) => <li key={c.id} className="flex items-start justify-between gap-3 py-3"><span className="min-w-0"><span className="block truncate text-[13.5px] font-semibold text-foreground">{c.name || c.email || "Customer"}</span><span className="block truncate text-[11.5px] text-faint-foreground">{[c.phone, c.email].filter(Boolean).join(" · ")}</span><span className="block text-[11.5px] text-faint-foreground">Joined {d(c.joined)}{c.owned ? " on your store" : ""} · last order {d(c.last_order)}</span></span><span className="shrink-0 text-right"><span className="block text-[13px] font-semibold text-foreground">{formatGHS(Number(c.spent))}</span><span className="block text-[11px] text-muted-foreground">{c.orders} order{c.orders === 1 ? "" : "s"}</span></span></li>)}</ul>
        )}
      </section>
    </div>
  );
}
