import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeft, CheckCircle2, History, Loader2, RefreshCw, Send, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Field, InlineAction, Money, Panel, Pill, Row, Rows, inputCls } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import Modal from "@/components/ui/modal";
import { adminDatabase, formatAdminDate } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { readMoolreBalance } from "@/lib/moolreQuote";
import { isOpenSend, MOOLRE_SENT_HISTORY_PATH, moolreErrorText, moolrePurposeLabel, moolreSendFee, moolreSendProblem, moolreStateOf, namesMatch, type MoolreSendForm } from "@/lib/moolreSends";
import { momoNumber, SEND_NETWORKS, SEND_PURPOSES, SENT_PREVIEW } from "@/lib/paystackSends";

/* Money sent from the Moolre wallet without opening Moolre's dashboard (25 Dec 2026, owner: "there is like a transfer on
   Moolre whereby I don't actually need to go into Moolre dashboard"). The database sends and books everything
   (admin_moolre_name_check / _name_result, admin_moolre_send_start, admin_moolre_send_status, admin_moolre_sends; master
   admin with the two-step sign-in to send). Refunds of Moolre-paid orders start from the order's Refund button. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chip = (on: boolean) => `rounded-xl border px-3 py-2 text-[12.5px] ${on ? "border-primary/40 bg-primary/[0.1] font-semibold text-foreground" : "border-white/10 text-muted-foreground"}`;

export function MoolrePayoutsPanel({ isMaster }: { isMaster: boolean }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentKey, setSentKey] = useState(0);
  const load = useCallback(async () => { setLoading(true); setBalance(await readMoolreBalance()); setLoading(false); }, []);
  useEffect(() => { if (isMaster) void load(); }, [isMaster, load]);
  if (!isMaster) return null;
  return <>
    <Panel title="Moolre payouts" icon={Wallet} action={<Button variant="quiet" size="sm" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></Button>}>
      <div className="yg-a-stat min-w-0 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
        <p className="text-[10.5px] text-faint-foreground">Moolre balance</p>
        <p className="mt-0.5 text-[17px] font-semibold leading-tight tabular-nums">{balance == null ? (loading ? "—" : "Not read") : <Money value={balance} tone="good" />}</p>
        <p className="mt-0.5 text-[11px] text-faint-foreground">Each send costs 1% at Moolre (at least GH₵0.50, at most GH₵5).</p>
        <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" onClick={() => setSending(true)}><Send size={14} />Send money</Button></div>
      </div>
      <p className="mt-2 text-[11.5px] text-muted-foreground">Refunds for Moolre-paid orders are sent from the order itself: Refund → To their MoMo.</p>
    </Panel>
    <MoolreSendModal open={sending} balance={balance} onClose={() => setSending(false)}
      onDone={() => { setSending(false); setSentKey((k) => k + 1); void load(); window.setTimeout(() => setSentKey((k) => k + 1), 20000); }} />
    <SentFromMoolre refreshKey={sentKey} />
  </>;
}

const EMPTY: MoolreSendForm = { number: "", network: null, amount: "", purpose: null, supplier: null, note: "" };

export function MoolreSendModal({ open, balance, onClose, onDone }: { open: boolean; balance: number | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<MoolreSendForm>(EMPTY);
  const [suppliers, setSuppliers] = useState<{ code: string; name: string }[]>([]);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [check, setCheck] = useState<{ id: number; name: string | null; note: string | null } | null>(null);
  const [busy, setBusy] = useState<"" | "checking" | "sending">("");
  const alive = useRef(true);
  useEffect(() => { alive.current = open; }, [open]);
  useEffect(() => {
    if (!open) return;
    setF(EMPTY); setStep("form"); setCheck(null); setBusy("");
    void db().from("suppliers").select("code, name, status").order("display_order").then((r: { data: { code: string; name: string; status?: string }[] | null }) =>
      setSuppliers((r.data ?? []).filter((s) => s.status !== "inactive").map(({ code, name }) => ({ code, name }))));
  }, [open]);
  const set = (k: Partial<MoolreSendForm>) => setF((x) => ({ ...x, ...k }));
  const amount = Number(f.amount.replace(/,/g, "")) || 0;
  const fee = moolreSendFee(amount);
  const problem = moolreSendProblem(f, balance);
  const num = momoNumber(f.number);

  const checkName = async () => {
    if (problem) return toast.error(problem);
    setBusy("checking");
    const started = await db().rpc("admin_moolre_name_check", { p_number: num, p_network: f.network });
    if (started.error) { setBusy(""); return toast.error(moolreErrorText(started.error.message)); }
    const id = Number(started.data);
    for (let i = 0; i < 30 && alive.current; i++) {
      await wait(1500);
      const r = await db().rpc("admin_moolre_name_result", { p_id: id });
      if (r.error) { setBusy(""); return toast.error(moolreErrorText(r.error.message)); }
      if (r.data?.state !== "waiting") { setBusy(""); setCheck({ id, name: r.data?.state === "found" ? r.data.name : null, note: r.data?.note ?? null }); setStep("confirm"); return; }
    }
    setBusy("");
  };
  const send = async () => {
    if (!check?.name) return;
    setBusy("sending");
    const { data, error } = await db().rpc("admin_moolre_send_start", { p_number: num, p_network: f.network, p_amount: amount, p_purpose: f.purpose, p_supplier: f.supplier, p_note: f.note.trim() || null, p_name_check: check.id });
    if (error || !data?.id) { setBusy(""); return toast.error(moolreErrorText(error?.message)); }
    let state = "sending"; let message: string | null = null;
    for (let i = 0; i < 10 && isOpenSend(state); i++) { await wait(3000); const s = await db().rpc("admin_moolre_send_status", { p_id: data.id }); state = s.data?.state ?? state; message = s.data?.message ?? null; }
    setBusy("");
    if (state === "success") toast.success(`Sent ${formatGHS(amount)} to ${check.name}.`);
    else if (state === "failed") toast.error(`Moolre did not send it: ${message ?? "failed"}. Nothing left the wallet.`);
    else toast.success(`Sending ${formatGHS(amount)} to ${check.name}. It shows Paid when Moolre confirms.`);
    onDone();
  };
  const purpose = SEND_PURPOSES.find((x) => x.value === f.purpose);
  const net = SEND_NETWORKS.find((x) => x.value === f.network)?.label;

  return <Modal open={open} onClose={() => { if (!busy) onClose(); }} label="Send money from Moolre">
    <div className="w-[min(92vw,440px)] p-5">
      {step === "form" ? <>
        <h2 className="text-[16px] font-semibold text-foreground">Send money from Moolre</h2>
        <p className="mt-1 text-[12.5px] text-muted-foreground">To any MoMo number. Moolre balance: <b className="text-foreground">{balance == null ? "not read" : formatGHS(balance)}</b>.</p>
        <div className="mt-3"><Field label="MoMo number"><input value={f.number} onChange={(e) => set({ number: e.target.value })} inputMode="tel" placeholder="0241234567" className={inputCls} /></Field></div>
        <div className="mt-3"><Field label="Network of this MoMo number"><div className="flex gap-2">{SEND_NETWORKS.map((n) => <button key={n.value} type="button" onClick={() => set({ network: n.value })} className={`flex-1 ${chip(f.network === n.value)}`}>{n.label}</button>)}</div></Field></div>
        <div className="mt-3"><Field label="Amount (GH₵)"><input value={f.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" placeholder="50" className={inputCls} /></Field></div>
        <div className="mt-3"><Field label="What is it for?"><div className="flex flex-wrap gap-2">{SEND_PURPOSES.map((x) => <button key={x.value} type="button" onClick={() => set({ purpose: x.value, supplier: x.value === "supplier_topup" ? f.supplier : null })} className={chip(f.purpose === x.value)}>{x.label}</button>)}</div></Field>
          {purpose && <p className="mt-1 text-[11.5px] text-muted-foreground">{purpose.books}</p>}</div>
        {f.purpose === "supplier_topup" && <div className="mt-3"><Field label="Which supplier"><div className="flex flex-wrap gap-2">{suppliers.map((s) => <button key={s.code} type="button" onClick={() => set({ supplier: s.code })} className={chip(f.supplier === s.code)}>{s.name}</button>)}</div></Field></div>}
        <div className="mt-3"><Field label={f.purpose === "expense" || f.purpose === "owner_withdrawal" ? "Note" : "Note (optional)"}><input value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder={f.purpose === "expense" ? "e.g. SMS credits, designer" : ""} className={inputCls} /></Field></div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" disabled={Boolean(busy)} onClick={onClose}>Cancel</Button><Button disabled={Boolean(busy) || Boolean(problem)} onClick={() => void checkName()}>{busy === "checking" ? <><Loader2 className="animate-spin" size={14} />Checking…</> : "Check name"}</Button></div>
        {problem && f.number && <p className="mt-2 text-right text-[11.5px] text-muted-foreground">{problem}</p>}
      </> : <>
        <button type="button" disabled={Boolean(busy)} onClick={() => setStep("form")} className="flex items-center gap-1 text-[12px] text-muted-foreground"><ArrowLeft size={13} />Change</button>
        <h2 className="mt-1 text-[16px] font-semibold text-foreground">Send {formatGHS(amount)} from Moolre</h2>
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
          <p className="text-[11px] text-faint-foreground">Moolre says this MoMo belongs to</p>
          <p className="mt-0.5 text-[17px] font-bold leading-tight text-foreground">{check?.name ?? "Not found"}</p>
          <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">{num} · {net}</p>
        </div>
        <dl className="mt-3 space-y-1 text-[12.5px]">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">For</dt><dd className="text-right text-foreground">{purpose?.label}{f.supplier ? ` · ${suppliers.find((s) => s.code === f.supplier)?.name ?? f.supplier}` : ""}{f.note.trim() ? ` · ${f.note.trim()}` : ""}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">They get</dt><dd className="font-semibold tabular-nums text-foreground">{formatGHS(amount)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Moolre charge</dt><dd className="tabular-nums text-foreground">{formatGHS(fee)}</dd></div>
          {balance != null && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Moolre balance after</dt><dd className="tabular-nums text-foreground">{formatGHS(balance)} → {formatGHS(Math.max(0, balance - amount - fee))}</dd></div>}
        </dl>
        {!check?.name && <p className="mt-3 flex items-start gap-1.5 text-[12.5px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />Moolre found no MoMo account for this number{check?.note ? ` (${check.note})` : ""}. Check the number and network.</p>}
        {check?.name && <p className="mt-3 text-[11.5px] text-muted-foreground">Recorded{purpose ? ` as ${purpose.label.toLowerCase()}` : ""} from the Moolre balance when Moolre confirms it.</p>}
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" disabled={Boolean(busy)} onClick={onClose}>Cancel</Button><Button disabled={Boolean(busy) || !check?.name} onClick={() => void send()}>{busy === "sending" ? <Loader2 className="animate-spin" size={14} /> : <Send size={14} />}{busy === "sending" ? "Sending…" : `Send ${formatGHS(amount)}`}</Button></div>
      </>}
    </div>
  </Modal>;
}

interface SentRow { id: string; momo_number: string; amount: number; purpose: string; supplier_name: string | null; note: string | null; resolved_name: string | null; state: string; message: string | null; created_at: string }

/** The latest few sends and refunds from the Moolre wallet; the rest are on the History page. */
export function SentFromMoolre({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<SentRow[] | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await db().rpc("admin_moolre_sends", { p_limit: SENT_PREVIEW + 1 });
    if (!error) setRows((data ?? []) as SentRow[]);
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  if (!rows || !rows.length) return null;
  return <Panel title="Sent from Moolre" icon={Send} note="money sent from the Moolre wallet" action={<InlineAction to={MOOLRE_SENT_HISTORY_PATH}>History</InlineAction>}>
    <Rows empty="Nothing sent yet.">{rows.slice(0, SENT_PREVIEW).map((r) => { const st = moolreStateOf(r.state, r.purpose); return (
      <Row key={r.id} primary={<>{r.resolved_name ?? r.momo_number} <Pill tone={st.tone}>{st.label}</Pill></>}
        secondary={`${moolrePurposeLabel(r.purpose)}${r.supplier_name ? ` · ${r.supplier_name}` : ""}${r.note ? ` · ${r.note}` : ""} · ${r.momo_number} · ${formatAdminDate(r.created_at)}${r.state === "failed" && r.message ? ` · ${r.message}` : ""}`}
        right={formatGHS(Number(r.amount))} tone={r.state === "failed" ? "bad" : "default"} />); })}</Rows>
    {rows.length > SENT_PREVIEW && <Link to={MOOLRE_SENT_HISTORY_PATH} className="mt-1 flex items-center justify-center gap-1 rounded-full border border-white/[0.1] py-2 text-[12px] font-semibold text-foreground hover:bg-white/[0.03]"><History size={13} />See all money sent from Moolre</Link>}
  </Panel>;
}

interface PayoutPreview { id: string; who: string; number: string | null; network: string | null; given_name: string | null; amount: number; fee: number; net: number; charge: number; keep: number; balance: number | null; problem: string | null }

/** "Pay with Moolre" on a waiting withdrawal (27 Dec 2026, owner approved the picture). Moolre's name for the number first;
 *  then phase1.admin_moolre_payout_start sends it (master + two-step; one open or paid Moolre send per withdrawal). */
export function PayWithMoolreModal({ payoutId, onClose, onDone }: { payoutId: string | null; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<PayoutPreview | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState<{ state: "checking" | "found" | "not_found"; id?: number; name?: string | null; note?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = payoutId !== null; }, [payoutId]);
  useEffect(() => {
    if (!payoutId) return;
    setP(null); setError(""); setName(null); setBusy(false);
    void (async () => {
      const r = await db().rpc("admin_moolre_payout_preview", { p_payout: payoutId });
      if (r.error || !r.data) { setError(moolreErrorText(r.error?.message)); return; }
      const n = (v: unknown) => Number(v ?? 0);
      const pv: PayoutPreview = { ...r.data, amount: n(r.data.amount), fee: n(r.data.fee), net: n(r.data.net), charge: n(r.data.charge), keep: n(r.data.keep), balance: r.data.balance == null ? null : n(r.data.balance) };
      setP(pv);
      if (pv.problem || !pv.number || !pv.network) return;
      setName({ state: "checking" });
      const started = await db().rpc("admin_moolre_name_check", { p_number: pv.number, p_network: pv.network });
      if (started.error) { setName(null); setError(moolreErrorText(started.error.message)); return; }
      const id = Number(started.data);
      for (let i = 0; i < 30 && alive.current; i++) {
        await wait(1500);
        const res = await db().rpc("admin_moolre_name_result", { p_id: id });
        if (res.error) { setName(null); setError(moolreErrorText(res.error.message)); return; }
        if (res.data?.state !== "waiting") { setName({ state: res.data?.state === "found" ? "found" : "not_found", id, name: res.data?.name ?? null, note: res.data?.note ?? null }); return; }
      }
    })();
  }, [payoutId]);

  const send = async () => {
    if (!payoutId || !p || name?.state !== "found" || name.id == null) return;
    setBusy(true);
    const { data, error: err } = await db().rpc("admin_moolre_payout_start", { p_payout: payoutId, p_name_check: name.id });
    if (err || !data?.id) { setBusy(false); setError(moolreErrorText(err?.message)); return; }
    let state = "sending"; let message: string | null = null;
    for (let i = 0; i < 10 && isOpenSend(state); i++) { await wait(3000); const st = await db().rpc("admin_moolre_send_status", { p_id: data.id }); state = st.data?.state ?? state; message = st.data?.message ?? null; }
    setBusy(false);
    if (state === "success") toast.success(`Paid ${formatGHS(p.net)} to ${p.who}. The agent has been emailed.`);
    else if (state === "failed") toast.error(`Moolre couldn't pay it: ${message ?? "failed"}. Nothing left the Moolre balance.`);
    else toast.success(`Sending ${formatGHS(p.net)} to ${p.who}. It shows Paid when Moolre confirms.`);
    onDone();
  };

  const net = SEND_NETWORKS.find((x) => x.value === p?.network)?.label;
  const match = name?.state === "found" ? namesMatch(name.name, p?.given_name) : null;
  const short = p?.balance != null && p.balance < p.net + p.charge;
  const problem = p?.problem ? moolreErrorText(p.problem) : short ? `The Moolre balance is ${formatGHS(p?.balance ?? 0)}. That isn't enough for this and Moolre's charge.` : null;
  const canSend = Boolean(p) && !problem && name?.state === "found" && !busy;
  return <Modal open={payoutId !== null} onClose={() => { if (!busy) onClose(); }} label="Pay with Moolre">
    <div className="w-[min(92vw,420px)] p-5">
      <h2 className="text-[16px] font-semibold text-foreground">Pay with Moolre{p ? ` · ${formatGHS(p.net)}` : ""}</h2>
      {!p ? <p className="mt-3 text-[12.5px] text-muted-foreground">{error || "Loading the withdrawal…"}</p> : <>
        <p className="mt-1 text-[12.5px] text-muted-foreground">{p.who} · withdrawal of {formatGHS(p.amount)}</p>
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
          <p className="text-[11px] text-faint-foreground">Moolre says this MoMo belongs to</p>
          {name?.state === "checking" ? <p className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground"><Loader2 className="animate-spin" size={14} />Asking Moolre…</p>
            : <p className="mt-0.5 text-[17px] font-bold leading-tight text-foreground">{name?.state === "found" ? name.name : "Not found"}</p>}
          <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">{p.number ?? "no number"}{net ? ` · ${net}` : ""}</p>
          {name?.state === "found" && <p className={`mt-2 flex items-center gap-1.5 text-[12px] font-semibold ${match ? "text-success" : "text-amber"}`}>
            {match ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            {p.given_name ? `Agent gave: ${p.given_name}${match ? " · matches" : " · doesn't match"}` : "The agent gave no name to compare"}
          </p>}
          {name?.state === "not_found" && <p className="mt-2 flex items-start gap-1.5 text-[12px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />Moolre found no MoMo account for this number{name.note ? ` (${name.note})` : ""}.</p>}
        </div>
        <dl className="mt-3 space-y-1 text-[12.5px]">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Agent asked for</dt><dd className="tabular-nums text-foreground">{formatGHS(p.amount)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Withdrawal fee (ours)</dt><dd className="tabular-nums text-foreground">{formatGHS(p.fee)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Agent gets</dt><dd className="font-semibold tabular-nums text-foreground">{formatGHS(p.net)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Moolre charge (we pay)</dt><dd className="tabular-nums text-foreground">{formatGHS(p.charge)}</dd></div>
          <div className="flex justify-between gap-3 border-t border-white/[0.08] pt-1"><dt className="text-muted-foreground">{p.keep >= 0 ? "We keep from this withdrawal" : "We lose on this withdrawal"}</dt>
            <dd className={`font-semibold tabular-nums ${p.keep >= 0 ? "text-success" : "text-danger"}`}>{p.keep >= 0 ? "+" : "−"}{formatGHS(Math.abs(p.keep))}</dd></div>
          {p.balance != null && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Moolre balance after</dt><dd className={`tabular-nums ${short ? "text-danger" : "text-foreground"}`}>{formatGHS(p.balance)} → {formatGHS(Math.max(0, p.balance - p.net - p.charge))}</dd></div>}
        </dl>
        {problem && <p className="mt-3 flex items-start gap-1.5 text-[12.5px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />{problem}</p>}
        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}
        {!problem && !error && <p className="mt-3 text-[11.5px] text-muted-foreground">Marked paid only when Moolre confirms the money arrived. It can never be sent twice.</p>}
      </>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={!canSend} onClick={() => void send()}>{busy ? <Loader2 className="animate-spin" size={14} /> : <Send size={14} />}{busy ? "Sending…" : `Send ${formatGHS(p?.net ?? 0)}`}</Button>
      </div>
    </div>
  </Modal>;
}
