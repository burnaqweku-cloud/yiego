import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ChevronDown, ChevronUp, History, Receipt, RefreshCw, Search, Send } from "lucide-react";
import { toast } from "sonner";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import CopyRef from "@/components/admin/CopyRef";
import { Panel, Pill, Segmented, Stat, StatGrid, inputCls } from "@/components/admin/ui";
import { adminDatabase } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { cn } from "@/lib/utils";
import { dayLabel, groupByDay, purposeLabel, SEND_NETWORKS, SEND_STATE, SENT_KIND_FILTERS, SENT_STATE_FILTERS, type SendState, type SentKindFilter, type SentStateFilter } from "@/lib/paystackSends";
import { moolrePurposeLabel, moolreStateOf } from "@/lib/moolreSends";

/* Admin → Agents → Payments → "Sent by you" → History (22 Dec 2026, owner: "the list is just going to keep going too
   long"). Every send from the Paystack balance, newest first, a day at a time (days and times on the device clock, like every admin date), 30 per page. Read-only: the figures
   come from phase1.admin_paystack_send_history (database sums for the month, never counted from the rows shown).
   The same page lists money sent from the Moolre wallet, refunds included (source "moolre", 25 Dec 2026), from
   phase1.admin_moolre_send_history. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

export interface SentHistoryRow {
  id: string; reference: string; transfer_code: string | null; momo_number: string; momo_network: string; amount: number; fee: number | null;
  purpose: string; supplier_name: string | null; note: string | null; resolved_name: string | null; state: SendState | "unclear"; message: string | null;
  created_at: string; updated_at: string;
}
interface Month { paid: number; count: number; charges: number; failed: number }

const PAGE = 30;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const kindChip = (on: boolean) => cn("shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11.5px]", on ? "border-primary/40 bg-primary/[0.1] font-semibold text-foreground" : "border-white/[0.08] text-muted-foreground");

type Kind = SentKindFilter | "refund" | "agent_payout";
const MOOLRE_KINDS: { value: Kind; label: string }[] = [SENT_KIND_FILTERS[0], { value: "refund", label: "Refunds" }, { value: "agent_payout", label: "Agent payouts" }, ...SENT_KIND_FILTERS.slice(1)];

export default function AdminPaystackSent({ source = "paystack" }: { source?: "paystack" | "moolre" }) {
  const moolre = source === "moolre";
  const [state, setState] = useState<SentStateFilter>("all");
  const [kind, setKind] = useState<Kind>("all");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<SentHistoryRow[] | null>(null);
  const [month, setMonth] = useState<Month | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => { const t = setTimeout(() => setSearch(typed.trim()), 400); return () => clearTimeout(t); }, [typed]);

  const fetchPage = useCallback(async (before: string | null) => {
    const { data, error } = await db().rpc(moolre ? "admin_moolre_send_history" : "admin_paystack_send_history", { p_state: state, p_kind: kind, p_search: search || null, p_before: before, p_limit: PAGE });
    if (error) { toast.error(error.message); return null; }
    return data as { rows: SentHistoryRow[]; has_more: boolean; month: Month };
  }, [state, kind, search, moolre]);

  const load = useCallback(async () => {
    setRows(null);
    const r = await fetchPage(null);
    setRows(r?.rows ?? []); setHasMore(Boolean(r?.has_more)); if (r?.month) setMonth(r.month);
  }, [fetchPage]);
  useEffect(() => { void load(); }, [load]);

  const older = async () => {
    if (!rows?.length) return;
    setLoadingMore(true);
    const r = await fetchPage(rows[rows.length - 1].created_at);
    setLoadingMore(false);
    if (r) { setRows([...rows, ...r.rows]); setHasMore(r.has_more); }
  };

  const days = useMemo(() => groupByDay(rows ?? []), [rows]);

  return (
    <div className="space-y-4">
      <Link to="/admin/agents/payouts" className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"><ArrowLeft size={13} />Payments</Link>
      <AdminPageHeader title={moolre ? "Money sent from Moolre" : "Money sent"} description={moolre ? "Everything sent from the Moolre wallet, refunds included, newest first." : "Everything sent from the Paystack balance, newest first."} action={
        <button type="button" onClick={() => void load()} className="rounded-lg border border-white/[0.1] p-1.5 text-muted-foreground hover:text-foreground" aria-label="Refresh"><RefreshCw size={14} /></button>
      } />

      <StatGrid cols={2}>
        <Stat icon={Send} tone="good" label="Paid this month" value={month ? formatGHS(month.paid) : "—"} note={month ? `${month.count} payment${month.count === 1 ? "" : "s"}${month.failed ? ` · ${month.failed} failed` : ""}` : undefined} />
        <Stat icon={Receipt} label={moolre ? "Moolre charges" : "Paystack charges"} value={month ? formatGHS(month.charges) : "—"} note={month ? (moolre ? "this month · 1%, GH₵0.50 to GH₵5" : "this month · GH₵1 a payment") : undefined} />
      </StatGrid>

      <Panel title="History" icon={History}>
        <div className="space-y-2">
          <Segmented<SentStateFilter> value={state} onChange={setState} options={SENT_STATE_FILTERS} />
          <div className="-mx-0.5 flex gap-1.5 overflow-x-auto px-0.5 pb-0.5">
            {(moolre ? MOOLRE_KINDS : SENT_KIND_FILTERS).map((k) => <button key={k.value} type="button" onClick={() => setKind(k.value)} className={kindChip(kind === k.value)}>{k.label}</button>)}
          </div>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint-foreground" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, number or reference" className={cn(inputCls, "pl-8")} />
          </div>
        </div>

        {rows === null ? <p className="py-6 text-center text-[12px] text-faint-foreground">Loading…</p>
          : rows.length === 0 ? <p className="py-6 text-center text-[12px] text-faint-foreground">{search || state !== "all" || kind !== "all" ? "Nothing matches. Try another filter." : "Nothing sent yet."}</p>
          : days.map((g) => (
            <div key={g.day} className="mt-4">
              <div className="flex items-baseline justify-between gap-2 border-b border-white/[0.07] pb-1">
                <p className="text-[11.5px] font-semibold text-muted-foreground">{dayLabel(g.day)}</p>
                <p className="text-[11px] tabular-nums text-faint-foreground">{g.paid > 0 ? `${formatGHS(g.paid)} paid` : "nothing paid"}</p>
              </div>
              <ul className="divide-y divide-white/[0.06]">
                {g.rows.map((r) => {
                  const st = moolre ? moolreStateOf(r.state, r.purpose) : SEND_STATE[r.state as SendState] ?? SEND_STATE.pending;
                  const bad = r.state === "failed" || r.state === "reversed";
                  const isOpen = open === r.id;
                  return (
                    <li key={r.id}>
                      <button type="button" onClick={() => setOpen(isOpen ? null : r.id)} className="flex w-full items-center gap-2.5 py-2 text-left hover:bg-white/[0.02]" aria-expanded={isOpen}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12.5px] text-foreground">{r.resolved_name ?? r.momo_number} <Pill tone={st.tone}>{st.label}</Pill></p>
                          <p className="truncate text-[11px] text-faint-foreground">{moolre ? moolrePurposeLabel(r.purpose) : purposeLabel(r.purpose)}{r.supplier_name ? ` · ${r.supplier_name}` : ""}{r.note ? ` · ${r.note}` : ""} · {time(r.created_at)}</p>
                        </div>
                        <p className={cn("shrink-0 text-[12.5px] font-semibold tabular-nums", bad ? "text-danger" : "text-foreground")}>{formatGHS(Number(r.amount))}</p>
                        {isOpen ? <ChevronUp size={14} className="shrink-0 text-faint-foreground" /> : <ChevronDown size={14} className="shrink-0 text-faint-foreground" />}
                      </button>
                      {isOpen && (
                        <dl className="mb-2 space-y-1 rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5 text-[11.5px]">
                          <div className="flex justify-between gap-3"><dt className="text-faint-foreground">MoMo</dt><dd className="text-right tabular-nums text-foreground">{r.momo_number} · {SEND_NETWORKS.find((n) => n.value === r.momo_network)?.label ?? r.momo_network}</dd></div>
                          <div className="flex justify-between gap-3"><dt className="text-faint-foreground">Sent</dt><dd className="text-right text-foreground">{time(r.created_at)}{r.state === "success" ? ` · paid ${time(r.updated_at)}` : ""}</dd></div>
                          <div className="flex justify-between gap-3"><dt className="text-faint-foreground">{moolre ? "Moolre charge" : "Paystack charge"}</dt><dd className="text-right tabular-nums text-foreground">{r.state === "success" ? formatGHS(Number(r.fee ?? 1)) : r.state === "failed" || r.state === "reversed" ? "None · nothing left the balance" : "Not confirmed yet"}</dd></div>
                          {bad && r.message && <div className="flex justify-between gap-3"><dt className="text-faint-foreground">Why</dt><dd className="text-right text-danger">{r.message}</dd></div>}
                          <div><dt className="text-faint-foreground">Reference</dt><dd className="mt-0.5 overflow-x-auto"><CopyRef value={r.reference} /></dd></div>
                          {r.transfer_code && <div className="flex items-center justify-between gap-3"><dt className="text-faint-foreground">{moolre ? "Moolre code" : "Paystack code"}</dt><dd className="min-w-0"><CopyRef value={r.transfer_code} /></dd></div>}
                        </dl>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

        {hasMore && rows && rows.length > 0 && (
          <button type="button" disabled={loadingMore} onClick={() => void older()} className="mt-3 w-full rounded-full border border-white/[0.1] py-2 text-[12px] font-semibold text-foreground hover:bg-white/[0.03] disabled:opacity-60">{loadingMore ? "Loading…" : "Show older"}</button>
        )}
      </Panel>
    </div>
  );
}
