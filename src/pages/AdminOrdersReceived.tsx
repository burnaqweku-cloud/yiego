import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ClipboardCopy, Download, Infinity as InfinityIcon, RotateCcw, Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { Money, Panel, Pill, Segmented, Stat, StatGrid, inputCls } from "@/components/admin/ui";
import DayFilter from "@/components/admin/DayFilter";
import { resolveDayMode, type DayMode } from "@/lib/dayFilter";
import { Button } from "@/components/ui/button";
import CopyRef from "@/components/admin/CopyRef";
import SupplierBadge, { useFallbackOrigins } from "@/components/admin/SupplierBadge";
import PaymentBadge from "@/components/admin/PaymentBadge";
import { adminDatabase, formatAdminDate } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { exactOrderReference, findAdminOrder } from "@/lib/admin-order-search";
import { csvText } from "@/lib/csv";
import { NUMBER_CHECK, RETRY_ALL_GAP_MS, readRetryAnswer, summaryLine, whyNotRetry, type FreshOrder, type RetryAllSummary } from "@/lib/retryAll";

/* Orders received, drilled in: every order behind one of the cards on the
   Orders page, for the same day or range. */
type Bucket = "all" | "delivered" | "waiting" | "refunded";
type Source = "all" | "platform" | "agents";
type Stage = "all" | "in_progress" | "awaiting_refund" | "verification" | "number_check" | "review" | "no_float";
const NO_FLOAT = /insufficient (wallet )?balance|insufficient funds|low balance/i;
// 5 Dec 2026 (owner): DataSika refuses with "number_check_unavailable" when it cannot check the number with MTN. Nothing is
// charged, so these get their own tab instead of sitting in Needs review, and Retry is safe (NUMBER_CHECK in lib/retryAll).
const FAILED_STATUSES = new Set(["failed", "rejected", "cancelled", "canceled"]);
// "Awaiting refund": the supplier failed it but has not refunded yet; nothing can happen until they do (then it moves on by itself).
const awaitingRefund = (o: Row) => o.status === "processing" && FAILED_STATUSES.has((o.supplier_status ?? "").toLowerCase());
const stageOf = (o: Row): Exclude<Stage, "all"> => o.admin_resolution_status === "awaiting_verification" ? "verification" : o.status.startsWith("failed") ? (NUMBER_CHECK.test(o.failure_reason ?? "") ? "number_check" : NO_FLOAT.test(o.failure_reason ?? "") ? "no_float" : "review") : awaitingRefund(o) ? "awaiting_refund" : "in_progress";
const STAGE_LABEL: Record<Stage, string> = { all: "All", in_progress: "In progress", awaiting_refund: "Awaiting refund", verification: "Verification", number_check: "Number check", review: "Needs review", no_float: "Supplier no money" };
interface Row { id: string; order_reference: string; product_id?: string | null; recipient_phone: string; amount: number; cost_amount: number | null; supplier_order_reference: string | null; supplier_retry_after: string | null; status: string; supplier_status: string | null; failure_reason: string | null; admin_resolution_status: string | null; paid_at: string; agent_id: string | null; api_client_id?: string | null; payment_provider?: string | null; wallet_ledger_entry_id?: string | null; networks: { name: string } | null; data_products: { name: string; capacity_gb: number } | null; suppliers: { code: string; name: string } | null }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { from: (t: string) => any };
const startOfDay = (d: Date) => { const x = new Date(d); x.setUTCHours(0, 0, 0, 0); return x; };
const endOfDay = (d: Date) => { const x = new Date(d); x.setUTCHours(23, 59, 59, 999); return x; };
const age = (from: string) => { const m = Math.max(0, Math.round((Date.now() - +new Date(from)) / 60000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`; };
const BUCKET_TITLE: Record<Bucket, string> = { all: "All orders", delivered: "Delivered", waiting: "Waiting to deliver", refunded: "Refunded" };

export default function AdminOrdersReceived() {
  const [params, setParams] = useSearchParams();
  const bucket = (params.get("bucket") as Bucket) || "all";
  const source = (params.get("source") as Source) || "all";
  const from = params.get("from") ?? new Date().toISOString().slice(0, 10);
  const to = params.get("to") ?? from;
  // One day or a run of days: the same two dates either way, so the query below never changes.
  const mode = resolveDayMode(params.get("mode"), from, to);
  const allTime = params.get("all") === "1"; // off by default: the date range rules unless the admin switches it on; loads only waiting orders
  const [rows, setRows] = useState<Row[]>([]);
  const origins = useFallbackOrigins(rows);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [referenceMatch, setReferenceMatch] = useState<Row | null>(null);
  useEffect(() => {
    let active = true;
    setReferenceMatch(null);
    const reference = exactOrderReference(search);
    if (!reference) return;
    const timer = window.setTimeout(() => {
      void findAdminOrder(adminDatabase(), reference).then((order) => { if (active) setReferenceMatch(order as Row | null); }).catch(() => { if (active) toast.error("Could not search orders. Please try again."); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search]);
  const stage = (params.get("stage") as Stage) || "all";
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); p.set(k, v); setParams(p, { replace: true }); };
  // Writing the dates: both ends at once, with the one-day / range choice kept in the address so a
  // picked range whose ends happen to match doesn't snap back to the single-day control.
  const setRange = (r: { from: string; to: string }, next?: DayMode) => {
    const p = new URLSearchParams(params);
    p.set("from", r.from); p.set("to", r.to);
    if (next) p.set("mode", next); else p.delete("mode");
    setParams(p, { replace: true });
  };
  const switchMode = (next: DayMode) => setRange(next === "day" ? { from, to: from } : { from, to }, next);

  const [tick, setTick] = useState(0);
  const [retrying, setRetrying] = useState<string | null>(null);
  // "Retry all" on the Number check tab (lib/retryAll): one order at a time, each read again just before it is sent.
  const [bulk, setBulk] = useState<{ done: number; total: number; current: string } | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const stopRef = useRef(false);
  useEffect(() => {
    if (!bulk) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [bulk]);
  // "Try another supplier" on a row: every active supplier that sells that order's bundle, other than the current one.
  const [supplierOptions, setSupplierOptions] = useState<{ code: string; name: string; product_ids: Set<string> }[]>([]);
  useEffect(() => {
    void Promise.all([db().from("suppliers").select("id, code, name, status").eq("status", "active"), db().from("supplier_product_mappings").select("supplier_id, product_id").eq("is_active", true)])
      .then(([su, m]: [{ data: { id: string; code: string; name: string }[] | null }, { data: { supplier_id: string; product_id: string }[] | null }]) => {
        setSupplierOptions((su.data ?? []).map((x) => ({ code: x.code, name: x.name, product_ids: new Set((m.data ?? []).filter((r) => r.supplier_id === x.id).map((r) => r.product_id)) })));
      });
  }, []);
  const canTryElsewhere = (o: Row) => { const st = (o.supplier_status ?? "").toLowerCase(); return !["delivered", "refunded", "cancelled"].includes(o.status) && !o.supplier_retry_after && (["refunded", "refund", "not_approved"].includes(st) || o.admin_resolution_status === "awaiting_verification" || (!o.supplier_order_reference && !o.supplier_status)); };
  const trySupplier = async (o: Row, code: string, name: string) => {
    if (!window.confirm(`Send ${o.order_reference} to ${name} now? The previous supplier has not charged us for it, so this is a fresh send.`)) return;
    setRetrying(o.id);
    const r = await supabase.functions.invoke<{ error?: string; result?: { status?: string; reason?: string } }>("admin-order-action", { body: { action: "try_supplier", orderReference: o.order_reference, supplierCode: code } });
    setRetrying(null);
    if (r.error || r.data?.error) return toast.error(r.data?.error ?? r.error?.message ?? "Could not send.");
    if (r.data?.result?.status === "failed_needs_review") return toast.error(`Not sent: ${(r.data.result.reason ?? "supplier refused").replace(/_/g, " ")}`);
    if (r.data?.result?.status === "delivered") window.__lovableEvents?.track?.("project.data_bundle_delivered", { network: o.networks?.name ?? "Unknown", source: "supplier_fulfillment" });
    toast.success(`${o.order_reference} sent to ${name}.`); setTick((t) => t + 1);
  };
  // Same retry as the order page: re-sends a failed paid order to the supplier. Asks first (17 Nov 2026, owner: "not
  // every order needs to be retried"); the server still refuses if a supplier already took money for the order.
  const retry = async (o: Row) => {
    const bundle = [o.networks?.name, o.data_products?.capacity_gb ? `${o.data_products.capacity_gb}GB` : o.data_products?.name].filter(Boolean).join(" ");
    if (!window.confirm(`Send ${o.order_reference} (${bundle} to ${o.recipient_phone}) to ${o.suppliers?.name ?? "the supplier"} again?\n\nOnly retry an order the supplier refused and took no money for.`)) return;
    setRetrying(o.id);
    const r = await supabase.functions.invoke<{ error?: string; result?: { status?: string; reason?: string } }>("admin-order-action", { body: { action: "retry", orderReference: o.order_reference } });
    setRetrying(null);
    if (r.error || r.data?.error) return toast.error(r.data?.error ?? r.error?.message ?? "Retry failed.");
    if (r.data?.result?.status === "failed_needs_review") return toast.error(`Not sent: ${(r.data.result.reason ?? "supplier refused").replace(/_/g, " ")}`);
    if (r.data?.result?.status === "delivered") window.__lovableEvents?.track?.("project.data_bundle_delivered", { network: o.networks?.name ?? "Unknown", source: "supplier_fulfillment" });
    toast.success(`${o.order_reference} sent to the supplier.`); setTick((t) => t + 1);
  };
  // Retry all (5 Dec 2026, owner: "one by one and securely ... no duplicates"). Oldest first. Before each send the order
  // is read again and skipped unless it is still a paid number-check refusal with nothing at the supplier; the next
  // order waits for the server's answer plus a short gap; the run stops on any answer it cannot read (that order may
  // have reached the supplier) or when the supplier has no money. The server's own send guards apply to every send.
  const retryAll = async (orders: Row[]) => {
    if (bulk || retrying) return;
    const queue = [...orders].sort((a, b) => a.paid_at.localeCompare(b.paid_at));
    if (!queue.length) return;
    const suppliers = [...new Set(queue.map((o) => o.suppliers?.name ?? "the supplier"))].join(" / ");
    if (!window.confirm(`Send all ${queue.length} order${queue.length === 1 ? "" : "s"} to ${suppliers} again, one at a time?\n\n${suppliers} charged nothing for them. Each order is checked again just before it is sent, and the run stops at the first problem.`)) return;
    stopRef.current = false; setLastRun(null);
    const sum: RetryAllSummary = { sent: 0, refused: 0, skipped: 0, stopped: null };
    for (let i = 0; i < queue.length; i++) {
      const o = queue[i];
      if (stopRef.current) { sum.stopped = "you pressed Stop"; break; }
      setBulk({ done: i, total: queue.length, current: o.order_reference });
      const fresh = await db().from("orders").select("status, payment_status, failure_reason, supplier_order_reference, supplier_purchase_id, admin_resolution_status, send_lock_until").eq("id", o.id).maybeSingle() as { data: FreshOrder | null; error: { message: string } | null };
      if (fresh.error) { sum.stopped = `could not check ${o.order_reference}`; break; }
      if (whyNotRetry(fresh.data)) { sum.skipped++; continue; }
      setRetrying(o.id);
      let answer: Parameters<typeof readRetryAnswer>[0];
      try { answer = await supabase.functions.invoke<{ error?: string; result?: { status?: string; reason?: string } }>("admin-order-action", { body: { action: "retry", orderReference: o.order_reference } }); }
      catch (e) { answer = { error: { message: e instanceof Error ? e.message : "no answer" } }; }
      setRetrying(null);
      const out = readRetryAnswer(answer);
      if (out.kind === "stop") { sum.stopped = `${o.order_reference}: ${out.reason}. Check it before trying again.`; break; }
      if (out.kind === "sent") sum.sent++; else if (out.kind === "refused") sum.refused++; else sum.skipped++;
      if (i < queue.length - 1) await new Promise((r) => setTimeout(r, RETRY_ALL_GAP_MS));
    }
    setBulk(null);
    const line = summaryLine(sum); setLastRun(line);
    if (sum.stopped) toast.error(`Retry all: ${line}`); else toast.success(`Retry all: ${line}`);
    setTick((t) => t + 1);
  };
  useEffect(() => {
    let mounted = true; setLoading(true);
    // The API returns at most 1000 rows per read, so everything is read in pages of 1000 (20 Nov 2026: a busy week
    // passed 1,000 orders and the list stopped at 1000). "All time" fetches only the orders still waiting (the other
    // buckets are per-range anyway).
    const cols = "id, order_reference, product_id, recipient_phone, amount, cost_amount, supplier_order_reference, supplier_retry_after, status, supplier_status, failure_reason, admin_resolution_status, paid_at, agent_id, api_client_id, payment_provider, wallet_ledger_entry_id, networks(name), data_products(name, capacity_gb), suppliers(code, name)";
    const fetchAll = async () => {
      const out: Row[] = [];
      for (let page = 0; page < 20; page++) {
        let q = db().from("orders").select(cols).eq("payment_status", "succeeded");
        q = allTime ? q.not("status", "in", "(delivered,refunded,cancelled)") : q.gte("paid_at", startOfDay(new Date(from)).toISOString()).lte("paid_at", endOfDay(new Date(to)).toISOString());
        const r = await q.order("paid_at", { ascending: false }).order("id", { ascending: true }).range(page * 1000, page * 1000 + 999);
        const batch = (r.data ?? []) as Row[]; out.push(...batch); if (batch.length < 1000) break;
      }
      return out;
    };
    void fetchAll().then((data) => { if (mounted) { setRows(data); setLoading(false); } });
    return () => { mounted = false; };
  }, [from, to, allTime, tick]);

  const inBucket = (o: Row) => bucket === "all" || (bucket === "delivered" && o.status === "delivered") || (bucket === "refunded" && o.status === "refunded") || (bucket === "waiting" && !["delivered", "refunded", "cancelled"].includes(o.status));
  const inSource = (o: Row) => source === "all" || (source === "agents" ? o.agent_id != null : o.agent_id == null);
  const q = search.trim().toLowerCase();
  const inStage = (o: Row) => bucket !== "waiting" || stage === "all" || stageOf(o) === stage;
  const list = useMemo(() => exactOrderReference(search) && referenceMatch ? [referenceMatch] : rows.filter((o) => inBucket(o) && inSource(o) && inStage(o) && (!q || o.order_reference.toLowerCase().includes(q) || o.recipient_phone.includes(q) || (o.networks?.name ?? "").toLowerCase().includes(q))), [rows, bucket, source, stage, q, search, referenceMatch]); // eslint-disable-line react-hooks/exhaustive-deps
  const waitingRows = rows.filter((o) => inSource(o) && !["delivered", "refunded", "cancelled"].includes(o.status));
  const stageCounts = (["in_progress", "awaiting_refund", "verification", "number_check", "review", "no_float"] as const).map((st) => ({ st, n: waitingRows.filter((o) => stageOf(o) === st).length }));
  const counts = { all: rows.filter(inSource).length, delivered: rows.filter((o) => inSource(o) && o.status === "delivered").length, waiting: rows.filter((o) => inSource(o) && !["delivered", "refunded", "cancelled"].includes(o.status)).length, refunded: rows.filter((o) => inSource(o) && o.status === "refunded").length };
  const total = list.reduce((a, o) => a + Number(o.amount), 0);
  const reasonOf = (o: Row) => o.admin_resolution_status === "awaiting_verification" ? "MTN verification" : stageOf(o) === "number_check" ? `${o.suppliers?.name ?? "The supplier"} couldn't check this number with MTN. Nothing was charged.` : o.status === "failed_needs_review" ? (o.failure_reason ?? "failed at supplier") : awaitingRefund(o) ? `${o.suppliers?.name ?? "supplier"} ${o.supplier_status} — waiting for their refund, then it moves on by itself` : o.status === "processing" && o.supplier_retry_after && !o.supplier_order_reference && o.supplier_status === "number_check_unavailable" ? `${o.suppliers?.name ?? "The supplier"} couldn't check this number with MTN. Nothing was charged. Sending again by itself at ${new Date(o.supplier_retry_after).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : o.status === "processing" && o.supplier_retry_after && !o.supplier_order_reference ? `${o.suppliers?.name ?? "supplier"} asked us to wait (same number got a bundle in the last 10 min) — re-sending at ${new Date(o.supplier_retry_after).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : o.status === "processing" ? `${o.suppliers?.name ?? "supplier"} says ${o.supplier_status ?? "processing"}` : o.status.replace(/_/g, " ");

  const exportCsv = () => {
    const lines = [["paid at", "order", "network", "bundle", "recipient", "amount", "status", "detail", "source"], ...list.map((o) => [o.paid_at, o.order_reference, o.networks?.name ?? "", o.data_products?.name ?? "", o.recipient_phone, Number(o.amount).toFixed(2), o.status, reasonOf(o).replace(/"/g, "'"), o.agent_id ? "agent" : "platform"])];
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csvText(lines)], { type: "text/csv" })); a.download = `datayego-orders-${bucket}-${from}-${to}.csv`; a.click();
  };

  return (
    <div className="space-y-5">
      <AdminPageHeader title={`${BUCKET_TITLE[bucket]} · ${from === to ? from : `${from} → ${to}`}`} description="Every order behind the card, for the same day or range." action={<div className="flex gap-2"><Link to="/admin/orders"><Button variant="ghost" size="sm"><ArrowLeft size={14} />Orders</Button></Link><Button variant="ghost" size="sm" onClick={exportCsv}><Download size={14} />CSV</Button></div>} />
      <StatGrid cols={4}>
        <Stat loading={loading} label="All" value={String(counts.all)} tone={bucket === "all" ? "good" : "default"} onClick={() => set("bucket", "all")} />
        <Stat loading={loading} label="Delivered" value={String(counts.delivered)} tone={bucket === "delivered" ? "good" : "default"} onClick={() => set("bucket", "delivered")} />
        <Stat loading={loading} label="Waiting" value={String(counts.waiting)} note={(() => { const n = rows.filter((o) => inSource(o) && awaitingRefund(o)).length; return n ? `${n} awaiting a supplier refund` : undefined; })()} tone={bucket === "waiting" ? "warn" : "default"} onClick={() => set("bucket", "waiting")} />
        <Stat loading={loading} label="Refunded" value={String(counts.refunded)} tone={bucket === "refunded" ? "bad" : "default"} onClick={() => set("bucket", "refunded")} />
      </StatGrid>
      <Panel title={BUCKET_TITLE[bucket]} note={`${list.length} orders · ${formatGHS(total)}${allTime ? " · all time" : ""}`} action={<div className="flex items-center gap-1.5">
        {bucket === "waiting" && <Button size="sm" variant={allTime ? "primary" : "ghost"} onClick={() => set("all", allTime ? "0" : "1")} title="Ignore the dates and show every waiting order since launch"><InfinityIcon size={14} />All time</Button>}
        {bucket === "waiting" && stage === "awaiting_refund" && list.length > 0 && <Button size="sm" variant="ghost" title="Copy these orders in a form you can paste to the supplier's support" onClick={() => {
          const bySupplier = new Map<string, Row[]>(); for (const o of list) { const k = o.suppliers?.name ?? "Supplier"; bySupplier.set(k, [...(bySupplier.get(k) ?? []), o]); }
          const text = [...bySupplier.entries()].map(([name, rows]) => `${name} — ${rows.length} order${rows.length === 1 ? "" : "s"} marked ${[...new Set(rows.map((o) => o.supplier_status))].join("/")} but not yet refunded:\n` + rows.map((o, i) => `${i + 1}. Ref ${o.order_reference}${o.supplier_order_reference ? ` (your ID ${o.supplier_order_reference})` : ""} · ${o.networks?.name ?? ""} ${o.data_products?.capacity_gb ?? ""}GB · ${o.recipient_phone} · charged GH₵${Number(o.cost_amount ?? 0).toFixed(2)} · ${formatAdminDate(o.paid_at)} · status ${o.supplier_status}`).join("\n") + "\nPlease refund these to our balance or confirm their status. Thank you.").join("\n\n");
          void navigator.clipboard.writeText(text).then(() => toast.success(`${list.length} order${list.length === 1 ? "" : "s"} copied for the supplier.`));
        }}><ClipboardCopy size={14} />Copy all</Button>}
      </div>}>
        <div className="mb-2 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <label className="relative block"><Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint-foreground" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Order, phone, network" className={`${inputCls} pl-8`} /></label>
          <Segmented<Source> value={source} onChange={(v) => set("source", v)} options={[{ value: "all", label: "All" }, { value: "platform", label: "YG" }, { value: "agents", label: "Agents" }]} />
          <DayFilter mode={mode} from={from} to={to} onChange={setRange} onMode={switchMode} />
        </div>
        {bucket === "waiting" && (
          <div className="mb-2"><Segmented<Stage> value={stage} onChange={(v) => set("stage", v)} options={[{ value: "all", label: `All (${waitingRows.length})` }, ...stageCounts.filter((x) => x.n > 0).map((x) => ({ value: x.st, label: `${STAGE_LABEL[x.st]} (${x.n})` }))]} /></div>
        )}
        {bucket === "waiting" && stage === "number_check" && (() => {
          const todo = list.filter((o) => stageOf(o) === "number_check");
          if (!todo.length && !bulk && !lastRun) return null;
          return <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-[12px] text-muted-foreground">
            {bulk
              ? <><span className="font-semibold text-foreground">Sending {bulk.done + 1} of {bulk.total}</span><span>· {bulk.current}</span><span className="text-faint-foreground">one at a time, keep this page open</span><Button size="sm" variant="ghost" className="ml-auto" onClick={() => { stopRef.current = true; }}>Stop</Button></>
              : <>{todo.length > 0 && <Button size="sm" variant="primary" disabled={retrying !== null} onClick={() => void retryAll(todo)}><RotateCcw size={12} />Retry all ({todo.length})</Button>}
                <span>{lastRun ? `Last run: ${lastRun}` : "Sends them again one at a time, oldest first. Each is checked just before it goes."}</span></>}
          </div>;
        })()}
        <ul className="divide-y divide-white/[0.06]">
          {!loading && list.length === 0 && <li className="py-5 text-center text-[12px] text-faint-foreground">Nothing here for this filter.</li>}
          {list.map((o) => (
            <li key={o.id} className="flex items-start gap-2.5 py-2">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-foreground"><SupplierBadge supplier={o.suppliers} from={origins[o.id]} /><CopyRef value={o.order_reference} /><PaymentBadge order={o} />{o.agent_id && <AgentTag reference={o.order_reference} />}{o.api_client_id && <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-800" title="Placed through the DataYego API by a seller">API</span>} <span className="font-normal text-muted-foreground">· {o.networks?.name} {o.data_products?.capacity_gb}GB → {o.recipient_phone}</span></p>
                <p className="text-[11px] text-faint-foreground">paid {formatAdminDate(o.paid_at)} · {age(o.paid_at)} ago · {reasonOf(o)}</p>
              </div>
              <div className="flex max-w-[55%] flex-col items-end gap-1.5 text-right">
                <p className="text-[12.5px] font-semibold tabular-nums">{formatGHS(Number(o.amount))}</p>
                <Pill tone={o.status === "delivered" ? "good" : o.status === "refunded" ? "bad" : "warn"}>{o.status === "delivered" ? "delivered" : o.status === "refunded" ? "refunded" : o.admin_resolution_status === "awaiting_verification" ? "verification" : o.admin_resolution_status === "wrong_network" ? "wrong network" : o.status.startsWith("failed") ? "review" : awaitingRefund(o) ? "awaiting refund" : "in progress"}</Pill>
                {canTryElsewhere(o) && (() => { const others = supplierOptions.filter((x) => x.code !== o.suppliers?.code && x.product_ids.has(o.product_id ?? "")); return others.length ? <select value="" disabled={retrying !== null || bulk !== null} onChange={(e) => { const x = others.find((y) => y.code === e.target.value); if (x) void trySupplier(o, x.code, x.name); }} className="max-w-full rounded-full border border-border bg-transparent px-2 py-1 text-[11.5px] text-foreground disabled:opacity-50" aria-label={`Try another supplier for ${o.order_reference}`}><option value="">{retrying === o.id ? "Sending…" : "Try another supplier…"}</option>{others.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select> : null; })()}
                <div className="flex flex-wrap justify-end gap-1.5">
                  {/* 17 Nov 2026: no Refund button in this list (it was for a payment problem that is over; refunds are on the
                      order page). Retry only where the supplier refused the order: Needs review, Number check and Supplier no money. */}
                  {(stageOf(o) === "review" || stageOf(o) === "number_check" || stageOf(o) === "no_float") && <Button size="sm" variant="ghost" aria-label={`Retry ${o.order_reference}`} disabled={retrying !== null || bulk !== null} onClick={() => void retry(o)}><RotateCcw size={11} />{retrying === o.id ? "Sending…" : "Retry"}</Button>}
                </div>
              </div>
            </li>))}
        </ul>
      </Panel>
    </div>
  );
}

/* 20 Nov 2026 (owner): an agent buying for himself from his dashboard gets a YG reference like our own orders, so in
   "All" it looked like a customer order at a lower price (GH₵4.00 agent price beside GH₵4.10). Every agent order now
   says whose it is: "Agent's own" (bought for himself, YG reference) or "Agent store" (his customer, AG reference). */
function AgentTag({ reference }: { reference: string }) {
  const own = !reference.startsWith("AG-");
  return <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800" title={own ? "An agent bought this for himself at his agent price" : "Bought in an agent's store"}>{own ? "Agent's own" : "Agent store"}</span>;
}

