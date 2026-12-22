import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, History, Send, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Field, InlineAction, Panel, Pill, Row, Rows, inputCls } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import Modal from "@/components/ui/modal";
import { supabase } from "@/integrations/supabase/client";
import { adminDatabase, formatAdminDate } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { momoNumber, purposeLabel, SEND_NETWORKS, SEND_PURPOSES, SEND_STATE, SENT_HISTORY_PATH, SENT_PREVIEW, sendFormProblem, type SendForm, type SendState } from "@/lib/paystackSends";

/* Send money from the Paystack balance to any MoMo number (17 Dec 2026, owner). Edge function agent-payout-paystack
   (send_preview, send_money; master admin with the two-step sign-in) does the sending; phase1.admin_paystack_sends lists
   them. The approval link lets these through because they are ours. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call<T = any>(body: Record<string, unknown>): Promise<T & { error?: string }> {
  const { data, error } = await supabase.functions.invoke("agent-payout-paystack", { body });
  if (data) return data as T & { error?: string };
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === "function") { try { const b = await ctx.json(); if (b?.error) return { error: String(b.error) } as T & { error?: string }; } catch { /* fall through */ } }
  return { error: error?.message ?? "No answer from the server." } as T & { error?: string };
}

const EMPTY: SendForm = { number: "", network: null, amount: "", purpose: null, supplier: null, note: "" };
const chip = (on: boolean) => `rounded-xl border px-3 py-2 text-[12.5px] ${on ? "border-primary/40 bg-primary/[0.1] font-semibold text-foreground" : "border-white/10 text-muted-foreground"}`;

interface Preview { resolvedName?: string | null; balance?: number | null; charge?: number; problem?: string | null }

export function SendMoneyModal({ open, balance, onClose, onDone }: { open: boolean; balance: number | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<SendForm>(EMPTY);
  const [suppliers, setSuppliers] = useState<{ code: string; name: string }[]>([]);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setF(EMPTY); setStep("form"); setP(null);
    void db().from("suppliers").select("code, name, status").order("display_order").then((r: { data: { code: string; name: string; status?: string }[] | null }) =>
      setSuppliers((r.data ?? []).filter((s) => s.status !== "inactive").map(({ code, name }) => ({ code, name }))));
  }, [open]);
  const set = (k: Partial<SendForm>) => setF((x) => ({ ...x, ...k }));
  const amount = Number(f.amount.replace(/,/g, "")) || 0;
  const problem = sendFormProblem(f, balance);

  const check = async () => {
    if (problem) return toast.error(problem);
    setBusy(true);
    const r = await call<Preview>({ action: "send_preview", number: momoNumber(f.number), network: f.network, amount });
    setBusy(false);
    if (r.error) return toast.error(r.error);
    setP(r); setStep("confirm");
  };
  const send = async () => {
    if (!p?.resolvedName) return;
    setBusy(true);
    const r = await call<{ state?: string; note?: string }>({ action: "send_money", number: momoNumber(f.number), network: f.network, amount, purpose: f.purpose, supplier: f.supplier, note: f.note.trim() || null, confirmName: p.resolvedName });
    setBusy(false);
    if (r.error) return toast.error(r.error);
    toast.success(r.state === "success" ? `Sent ${formatGHS(amount)} to ${p.resolvedName}.` : `Sending ${formatGHS(amount)} to ${p.resolvedName}. It shows Paid when Paystack confirms.`);
    onDone();
  };
  const purpose = SEND_PURPOSES.find((x) => x.value === f.purpose);
  const net = SEND_NETWORKS.find((x) => x.value === f.network)?.label;

  return <Modal open={open} onClose={onClose} label="Send money">
    <div className="w-[min(92vw,440px)] p-5">
      {step === "form" ? <>
        <h2 className="text-[16px] font-semibold text-foreground">Send money from Paystack</h2>
        <p className="mt-1 text-[12.5px] text-muted-foreground">To any MoMo number. Paystack balance: <b className="text-foreground">{balance == null ? "not read" : formatGHS(balance)}</b>.</p>
        <div className="mt-3"><Field label="MoMo number"><input value={f.number} onChange={(e) => set({ number: e.target.value })} inputMode="tel" placeholder="0241234567" className={inputCls} /></Field></div>
        <div className="mt-3"><Field label="Network of this MoMo number"><div className="flex gap-2">{SEND_NETWORKS.map((n) => <button key={n.value} type="button" onClick={() => set({ network: n.value })} className={`flex-1 ${chip(f.network === n.value)}`}>{n.label}</button>)}</div></Field></div>
        <div className="mt-3"><Field label="Amount (GH₵)"><input value={f.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" placeholder="50" className={inputCls} /></Field></div>
        <div className="mt-3"><Field label="What is it for?"><div className="flex flex-wrap gap-2">{SEND_PURPOSES.map((x) => <button key={x.value} type="button" onClick={() => set({ purpose: x.value, supplier: x.value === "supplier_topup" ? f.supplier : null })} className={chip(f.purpose === x.value)}>{x.label}</button>)}</div></Field>
          {purpose && <p className="mt-1 text-[11.5px] text-muted-foreground">{purpose.books}</p>}</div>
        {f.purpose === "supplier_topup" && <div className="mt-3"><Field label="Which supplier"><div className="flex flex-wrap gap-2">{suppliers.map((s) => <button key={s.code} type="button" onClick={() => set({ supplier: s.code })} className={chip(f.supplier === s.code)}>{s.name}</button>)}</div></Field></div>}
        <div className="mt-3"><Field label={f.purpose === "expense" || f.purpose === "owner_withdrawal" ? "Note" : "Note (optional)"}><input value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder={f.purpose === "expense" ? "e.g. SMS credits, designer" : ""} className={inputCls} /></Field></div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" onClick={onClose}>Cancel</Button><Button disabled={busy || Boolean(problem)} onClick={() => void check()}>{busy ? "Checking…" : "Check name"}</Button></div>
        {problem && f.number && <p className="mt-2 text-right text-[11.5px] text-muted-foreground">{problem}</p>}
      </> : <>
        <button type="button" onClick={() => setStep("form")} className="flex items-center gap-1 text-[12px] text-muted-foreground"><ArrowLeft size={13} />Change</button>
        <h2 className="mt-1 text-[16px] font-semibold text-foreground">Send {formatGHS(amount)}</h2>
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
          <p className="text-[11px] text-faint-foreground">Paystack says this MoMo belongs to</p>
          <p className="mt-0.5 text-[17px] font-bold leading-tight text-foreground">{p?.resolvedName ?? "Not found"}</p>
          <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">{momoNumber(f.number)} · {net}</p>
        </div>
        <dl className="mt-3 space-y-1 text-[12.5px]">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">For</dt><dd className="text-right text-foreground">{purpose?.label}{f.supplier ? ` · ${suppliers.find((s) => s.code === f.supplier)?.name ?? f.supplier}` : ""}{f.note.trim() ? ` · ${f.note.trim()}` : ""}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">They get</dt><dd className="font-semibold tabular-nums text-foreground">{formatGHS(amount)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Paystack charge</dt><dd className="tabular-nums text-foreground">{formatGHS(p?.charge ?? 1)}</dd></div>
          {p?.balance != null && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Paystack balance after</dt><dd className="tabular-nums text-foreground">{formatGHS(p.balance)} → {formatGHS(Math.max(0, p.balance - amount - (p.charge ?? 1)))}</dd></div>}
        </dl>
        {p?.problem && <p className="mt-3 flex items-start gap-1.5 text-[12.5px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />{p.problem}</p>}
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" onClick={onClose}>Cancel</Button><Button disabled={busy || !p?.resolvedName || Boolean(p?.problem)} onClick={() => void send()}><Send size={14} />{busy ? "Sending…" : `Send ${formatGHS(amount)}`}</Button></div>
      </>}
    </div>
  </Modal>;
}

interface SentRow { id: string; momo_number: string; momo_network: string; amount: number; purpose: string; supplier_name: string | null; note: string | null; resolved_name: string | null; state: SendState; message: string | null; created_at: string }

/** The latest few sends; the rest are on the History page (22 Dec 2026, owner: the list kept growing). */
export function SentByYou({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<SentRow[] | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await db().rpc("admin_paystack_sends", { p_limit: SENT_PREVIEW + 1 });
    if (!error) setRows((data ?? []) as SentRow[]);
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  if (!rows || !rows.length) return null;
  return <Panel title="Sent by you" icon={Send} note="money sent from the Paystack balance" action={<InlineAction to={SENT_HISTORY_PATH}>History</InlineAction>}>
    <Rows empty="Nothing sent yet.">{rows.slice(0, SENT_PREVIEW).map((r) => { const st = SEND_STATE[r.state] ?? SEND_STATE.pending; return (
      <Row key={r.id} primary={<>{r.resolved_name ?? r.momo_number} <Pill tone={st.tone}>{st.label}</Pill></>}
        secondary={`${purposeLabel(r.purpose)}${r.supplier_name ? ` · ${r.supplier_name}` : ""}${r.note ? ` · ${r.note}` : ""} · ${r.momo_number} · ${formatAdminDate(r.created_at)}${r.state === "failed" && r.message ? ` · ${r.message}` : ""}`}
        right={formatGHS(Number(r.amount))} tone={r.state === "failed" || r.state === "reversed" ? "bad" : "default"} />); })}</Rows>
    {rows.length > SENT_PREVIEW && <Link to={SENT_HISTORY_PATH} className="mt-1 flex items-center justify-center gap-1 rounded-full border border-white/[0.1] py-2 text-[12px] font-semibold text-foreground hover:bg-white/[0.03]"><History size={13} />See all money sent</Link>}
  </Panel>;
}
