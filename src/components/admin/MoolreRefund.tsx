import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, RotateCcw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Field, Segmented, inputCls } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { adminDatabase } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { isOpenSend, moolreErrorText, refundLines, refundProblemText } from "@/lib/moolreSends";
import { readMoolreQuote, type MoolreQuote } from "@/lib/moolreQuote";
import { SEND_NETWORKS } from "@/lib/paystackSends";

/* "To their MoMo" for a Moolre-paid order (25 Dec 2026, owner: "I want a panel refund for it ... I can do everything from
   my own admin panel"). The database decides and sends: admin_moolre_refund_quote (amounts), admin_moolre_name_check /
   _name_result (Moolre's name for the number), admin_moolre_refund_start (row lock, one refund per order, master + two-step)
   and admin_moolre_send_status. The order is marked refunded only when Moolre confirms the money arrived. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Name = { state: "idle" | "checking" | "found" | "not_found"; id?: number; name?: string | null; note?: string | null };

export default function MoolreMomoRefund({ reference, first, reason, onClose, onDone, onBusy }: {
  reference: string; first: MoolreQuote; reason: string; onClose: () => void; onDone: () => void; onBusy: (busy: boolean) => void;
}) {
  const [who, setWho] = useState<"customer" | "us">("customer");
  const [q, setQ] = useState<MoolreQuote>(first);
  const [number, setNumber] = useState(first.payer ?? "");
  const [network, setNetwork] = useState<string | null>(first.network ?? null);
  const [editing, setEditing] = useState(!first.payer);
  const [name, setName] = useState<Name>({ state: "idle" });
  const [error, setError] = useState("");
  const [sending, setSending] = useState<"no" | "starting" | "waiting" | "done" | "failed" | "slow">("no");
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { onBusy(sending === "starting" || sending === "waiting"); }, [sending, onBusy]);

  useEffect(() => {
    let active = true;
    void readMoolreQuote(reference, who === "customer").then((r) => { if (active && r) setQ(r); });
    return () => { active = false; };
  }, [reference, who]);

  const check = useCallback(async (num: string, net: string | null) => {
    if (!/^0[2-5]\d{8}$/.test(num.replace(/\D/g, "").replace(/^233/, "0")) || !net) { setName({ state: "idle" }); setError("Type a 10-digit MoMo number and choose its network."); return; }
    setName({ state: "checking" }); setError("");
    const started = await db().rpc("admin_moolre_name_check", { p_number: num, p_network: net });
    if (started.error) { if (alive.current) { setName({ state: "idle" }); setError(moolreErrorText(started.error.message)); } return; }
    const id = Number(started.data);
    for (let i = 0; i < 30 && alive.current; i++) {
      await wait(1500);
      const r = await db().rpc("admin_moolre_name_result", { p_id: id });
      if (r.error) { if (alive.current) { setName({ state: "idle" }); setError(moolreErrorText(r.error.message)); } return; }
      if (r.data?.state === "found") { if (alive.current) setName({ state: "found", id, name: r.data.name }); return; }
      if (r.data?.state === "not_found") { if (alive.current) setName({ state: "not_found", id, note: r.data.note }); return; }
    }
  }, []);
  // The number that paid is checked straight away, so the admin sees whose MoMo it is before anything else.
  useEffect(() => { if (first.payer && first.network) void check(first.payer, first.network); }, [first.payer, first.network, check]);

  const problem = refundProblemText(q.problem);
  const balanceShort = q.balance != null && q.balance < q.amount + q.fee;
  const canSend = name.state === "found" && !problem && !balanceShort && q.amount > 0 && sending === "no";

  const send = async () => {
    if (!canSend || name.id == null) return;
    setSending("starting"); setError("");
    const { data, error: err } = await db().rpc("admin_moolre_refund_start", {
      p_reference: reference, p_number: number, p_network: network, p_name_check: name.id, p_customer_pays: who === "customer", p_amount: q.amount,
      p_reason: reason.trim() || null,
    });
    if (err || !data?.id) { setSending("no"); setError(moolreErrorText(err?.message)); if (err?.message.includes("amount_changed")) void readMoolreQuote(reference, who === "customer").then((r) => r && setQ(r)); return; }
    setSending("waiting");
    for (let i = 0; i < 40 && alive.current; i++) {
      await wait(3000);
      const s = await db().rpc("admin_moolre_send_status", { p_id: data.id });
      const state = s.data?.state as string | undefined;
      if (state === "success") {
        setSending("done"); toast.success(`Refunded ${formatGHS(q.amount)} to ${name.name}.`); onDone(); onClose(); return;
      }
      if (state === "failed") { setSending("failed"); setError(`${s.data?.message ?? "Moolre did not send it."} The order was not marked refunded.`); onDone(); return; }
      if (state && !isOpenSend(state)) break;
    }
    if (alive.current) { setSending("slow"); onDone(); }
  };

  const net = SEND_NETWORKS.find((n) => n.value === network)?.label;
  const busy = sending === "starting" || sending === "waiting";
  return <div className="space-y-4">
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
      {editing ? <div className="space-y-2">
        <Field label="MoMo number"><input value={number} onChange={(e) => { setNumber(e.target.value); setName({ state: "idle" }); }} inputMode="tel" placeholder="0241234567" className={inputCls} disabled={busy} /></Field>
        <Field label="Network of this MoMo number"><div className="flex gap-2">{SEND_NETWORKS.map((n) => <button key={n.value} type="button" disabled={busy} onClick={() => { setNetwork(n.value); setName({ state: "idle" }); }}
          className={`flex-1 rounded-xl border px-3 py-2 text-[12.5px] ${network === n.value ? "border-primary/40 bg-primary/[0.1] font-semibold text-foreground" : "border-white/10 text-muted-foreground"}`}>{n.label}</button>)}</div></Field>
        <Button size="sm" variant="ghost" disabled={busy || name.state === "checking"} onClick={() => void check(number, network)}>{name.state === "checking" ? <><Loader2 className="animate-spin" size={14} />Checking…</> : "Check name"}</Button>
      </div> : <p className="text-[11px] text-faint-foreground">The number that paid · Moolre says it belongs to</p>}
      {name.state === "checking" && !editing && <p className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground"><Loader2 className="animate-spin" size={14} />Asking Moolre…</p>}
      {name.state === "found" && <p className="mt-1 text-[17px] font-bold leading-tight text-foreground">{name.name}</p>}
      {name.state === "not_found" && <p className="mt-1 flex items-start gap-1.5 text-[12.5px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />Moolre found no MoMo account for this number{name.note ? ` (${name.note})` : ""}.</p>}
      {!editing && <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">{number} · {net ?? "network unknown"}</p>}
      {!editing && !busy && <button type="button" onClick={() => setEditing(true)} className="mt-1 text-[11.5px] font-semibold text-primary-glow">Send to another number</button>}
    </div>

    <Field label="Who pays Moolre's charges?"><Segmented<"customer" | "us"> value={who} onChange={(v) => { if (!busy) setWho(v); }} options={[{ value: "customer", label: "Customer" }, { value: "us", label: "Us" }]} /></Field>

    <dl className="space-y-1 text-[12.5px]">
      {refundLines(q).map((l) => <div key={l.label} className="flex justify-between gap-3"><dt className="text-muted-foreground">{l.label}</dt>
        <dd className={`tabular-nums text-foreground ${l.strong ? "font-semibold" : ""}`}>{formatGHS(l.amount)}{l.note ? ` · ${l.note}` : ""}</dd></div>)}
      {q.balance != null && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Moolre balance after</dt>
        <dd className={`tabular-nums ${balanceShort ? "text-danger" : "text-foreground"}`}>{formatGHS(q.balance)} → {formatGHS(Math.max(0, q.balance - q.amount - q.fee))}</dd></div>}
    </dl>

    {problem && <p role="alert" className="text-sm leading-6 text-danger">{problem}</p>}
    {balanceShort && !problem && <p role="alert" className="text-sm leading-6 text-danger">The Moolre balance isn't enough for this refund and Moolre's charge.</p>}
    {error && <p role="alert" className="text-sm leading-6 text-danger">{error}</p>}
    {sending === "waiting" && <p className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground"><Loader2 className="animate-spin" size={14} />Sent to Moolre. Waiting for Moolre to confirm the money arrived…</p>}
    {sending === "slow" && <p className="flex items-start gap-1.5 text-[12.5px] text-amber"><CheckCircle2 size={14} className="mt-px shrink-0" />Moolre hasn't confirmed yet. It keeps being checked every minute; the order shows Refunded once Moolre confirms. You can close this.</p>}
    {sending === "no" && <p className="text-[11.5px] leading-5 text-muted-foreground">Marked refunded only when Moolre confirms the money arrived. A second tap, or a second admin, can never send it twice.</p>}

    <footer className="flex justify-end gap-2">
      <Button variant="quiet" disabled={busy} onClick={onClose}>{sending === "slow" || sending === "failed" ? "Close" : "Cancel"}</Button>
      {(sending === "no" || busy) && <Button disabled={!canSend} onClick={() => void send()}>{busy ? <Loader2 className="animate-spin" /> : <RotateCcw size={14} />}{busy ? "Sending…" : `Send ${formatGHS(q.amount)} refund`}</Button>}
    </footer>
  </div>;
}
