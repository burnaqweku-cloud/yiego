import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, Send, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Field, Money, Panel, inputCls } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import Modal from "@/components/ui/modal";
import { supabase } from "@/integrations/supabase/client";
import { adminDatabase } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { readMoolreBalance } from "@/lib/moolreQuote";
import { NUMBER_NETWORK_LABEL } from "@/lib/numberNetwork";
import { psLine, sendResultText, TOPUP_FROM, topupAmount, type PsTone, type TopupFrom } from "@/lib/paystackPayouts";
import { SendMoneyModal, SentByYou } from "@/components/admin/PaystackSendMoney";

/* Agent withdrawals paid from the Paystack balance (17 Dec 2026, owner: "I'm tired of these sending money one by one").
   Everything goes through edge function agent-payout-paystack (master admin, two-step sign-in); the database decides. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call<T = any>(body: Record<string, unknown>): Promise<T & { error?: string }> {
  const { data, error } = await supabase.functions.invoke("agent-payout-paystack", { body });
  if (data) return data as T & { error?: string };
  // A refused call still carries the server's own words in its body.
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === "function") { try { const b = await ctx.json(); if (b?.error) return { error: String(b.error) } as T & { error?: string }; } catch { /* fall through */ } }
  return { error: error?.message ?? "No answer from the server." } as T & { error?: string };
}

interface Status { balance: number | null; settings: { auto: boolean; maxAuto: number; lowBalance: number; otpOffAt?: string | null } }

export function PaystackPayoutsPanel({ isMaster, onChanged }: { isMaster: boolean; onChanged?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmAuto, setConfirmAuto] = useState<boolean | null>(null);
  const [topup, setTopup] = useState(false);
  const [sending, setSending] = useState(false); const [sentKey, setSentKey] = useState(0);
  // Who pays agents' withdrawals (27 Dec 2026, owner): Paystack or Moolre; auto-pay belongs to whichever pays.
  const [pay, setPay] = useState<{ via: "paystack" | "moolre"; auto: boolean; maxAuto: number } | null>(null);
  const [moolreBalance, setMoolreBalance] = useState<number | null>(null);
  const [confirmVia, setConfirmVia] = useState<"paystack" | "moolre" | null>(null);
  const load = useCallback(async () => {
    if (!isMaster) return;
    setLoading(true);
    const [r, ps, mb] = await Promise.all([call<Status & { ok?: boolean }>({ action: "status" }), db().rpc("admin_payout_settings", {}), readMoolreBalance()]);
    setLoading(false);
    if (!ps.error && ps.data) setPay({ via: ps.data.via === "moolre" ? "moolre" : "paystack", auto: ps.data.auto === true, maxAuto: Number(ps.data.max_auto ?? 200) });
    setMoolreBalance(mb);
    if (r.error) { toast.error(r.error); return; }
    setStatus({ balance: r.balance, settings: r.settings });
  }, [isMaster]);
  useEffect(() => { void load(); }, [load]);
  if (!isMaster) return null;

  const setAuto = async (on: boolean) => {
    const { error } = await db().rpc("admin_set_payout_paystack", { p_auto: on });
    setConfirmAuto(null);
    if (error) return toast.error(error.message.includes("not_allowed") ? "Master admin with two-step sign-in only." : error.message);
    toast.success(on ? "Auto-pay is on." : "Auto-pay is off."); void load();
  };
  const setVia = async (via: "paystack" | "moolre") => {
    const { error } = await db().rpc("admin_set_payout_via", { p_via: via });
    setConfirmVia(null);
    if (error) return toast.error(error.message.includes("not_allowed") ? "Master admin with two-step sign-in only." : error.message);
    toast.success(via === "moolre" ? "Withdrawals are now paid from Moolre." : "Withdrawals are now paid from Paystack."); void load(); onChanged?.();
  };
  const via = pay?.via ?? "paystack";
  const viaName = via === "moolre" ? "Moolre" : "Paystack";
  const auto = pay?.auto ?? status?.settings.auto ?? false;
  const low = status?.balance != null && status.balance < (status.settings.lowBalance ?? 100);

  return <>
    <Panel title="Agent payouts" icon={Send} action={<Button variant="quiet" size="sm" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></Button>}>
      <div className="yg-a-stat mb-2 min-w-0 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
        <p className="text-[10.5px] text-faint-foreground">Pay agents' withdrawals from</p>
        <div className="mt-1 flex gap-1.5" role="group" aria-label="Pay withdrawals from">
          {(["paystack", "moolre"] as const).map((v) => <button key={v} type="button" disabled={!pay} onClick={() => v !== via && setConfirmVia(v)}
            className={`flex-1 rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold ${via === v ? "border-primary/40 bg-primary/[0.12] text-primary-glow" : "border-white/10 text-muted-foreground"}`}>{v === "moolre" ? "Moolre" : "Paystack"}</button>)}
        </div>
        <div className="mt-1.5 text-[11px] leading-snug text-faint-foreground">{via === "moolre"
          ? "Withdrawals are paid from the Moolre balance. Moolre charges 1% (at least GH₵0.50); the agent's GH₵1 withdrawal fee covers it up to GH₵100."
          : "Withdrawals are paid from the Paystack balance. Paystack charges GH₵1 a payout; the agent's GH₵1 withdrawal fee covers it."}</div>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className={`yg-a-stat min-w-0 rounded-xl border p-2.5 ${via === "moolre" ? "border-primary/30 bg-primary/[0.05]" : "border-white/[0.07] bg-white/[0.025]"}`}>
          <p className="text-[10.5px] text-faint-foreground">Moolre balance{via === "moolre" ? " · in use" : ""}</p>
          <p className="mt-0.5 text-[17px] font-semibold leading-tight tabular-nums">{moolreBalance == null ? (loading ? "—" : "Not read") : <Money value={moolreBalance} tone="good" />}</p>
        </div>
        <div className={`yg-a-stat min-w-0 rounded-xl border p-2.5 ${via === "paystack" ? "border-primary/30 bg-primary/[0.05]" : "border-white/[0.07] bg-white/[0.025]"}`}>
          <p className="text-[10.5px] text-faint-foreground">Paystack balance{via === "paystack" ? " · in use" : ""}</p>
          <p className="mt-0.5 text-[17px] font-semibold leading-tight tabular-nums">{status?.balance == null ? (loading ? "—" : "Not read") : <Money value={status.balance} tone={low ? "warn" : "good"} />}</p>
          <p className="mt-0.5 text-[11px] text-faint-foreground">{low ? "Running low. Top up to keep paying agents." : "Each payout costs GH₵1 at Paystack, paid by us."}</p>
          <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" onClick={() => setSending(true)}><Send size={14} />Send money</Button><Button size="sm" variant="ghost" onClick={() => setTopup(true)}>Record a top-up</Button></div>
        </div>
        <div className="yg-a-stat min-w-0 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5 sm:col-span-2">
          <p className="text-[10.5px] text-faint-foreground">Auto-pay</p>
          <div className="mt-1 flex gap-1.5" role="group" aria-label="Auto-pay">
            {[false, true].map((on) => <button key={String(on)} type="button" disabled={!status} onClick={() => on !== auto && setConfirmAuto(on)}
              className={`flex-1 rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold ${auto === on ? (on ? "border-primary/40 bg-primary/[0.12] text-primary-glow" : "border-white/20 bg-white/[0.06] text-foreground") : "border-white/10 text-muted-foreground"}`}>{on ? "On" : "Off"}</button>)}
          </div>
          <div className="mt-1.5 text-[11px] leading-snug text-faint-foreground">{auto
            ? `New withdrawals up to ${formatGHS(pay?.maxAuto ?? status?.settings.maxAuto ?? 200)} are paid from ${viaName} by themselves when the checks pass. Anything else waits here for you.`
            : `You pay each one with "Pay with ${viaName}". Turn on to pay new ones by themselves.`}</div>
        </div>
      </div>
      {status && <OtpOffBox offAt={status.settings.otpOffAt ?? null} onDone={() => void load()} />}
    </Panel>
    <Modal open={confirmAuto !== null} onClose={() => setConfirmAuto(null)} label="Auto-pay">
      <div className="w-[min(92vw,420px)] p-5">
        <h2 className="text-[16px] font-semibold text-foreground">{confirmAuto ? "Turn on auto-pay?" : "Turn off auto-pay?"}</h2>
        {confirmAuto ? <>
          <p className="mt-1 text-[12.5px] text-muted-foreground">From now on, each new withdrawal is paid from the {viaName} balance by itself, only when all of these are true:</p>
          <ul className="mt-2 space-y-1 text-[12.5px] text-foreground">
            <li>• The agent chose the network of the MoMo number</li>
            <li>• The name on the MoMo matches the name the agent gave</li>
            <li>• The payout number wasn't changed in the last 24 hours</li>
            <li>• It is {formatGHS(status?.settings.maxAuto ?? 200)} or less</li>
            <li>• The {viaName} balance is enough</li>
          </ul>
          <p className="mt-2 text-[12.5px] text-muted-foreground">Anything else waits here with the reason. Withdrawals already waiting are not touched. You get a notification for each payout.</p>
        </> : <p className="mt-1 text-[12.5px] text-muted-foreground">New withdrawals will wait for you again. Anything {viaName} is already sending carries on.</p>}
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" onClick={() => setConfirmAuto(null)}>Cancel</Button><Button onClick={() => confirmAuto !== null && void setAuto(confirmAuto)}>{confirmAuto ? "Turn on" : "Turn off"}</Button></div>
      </div>
    </Modal>
    <Modal open={confirmVia !== null} onClose={() => setConfirmVia(null)} label="Pay withdrawals from">
      <div className="w-[min(92vw,420px)] p-5">
        <h2 className="text-[16px] font-semibold text-foreground">Pay withdrawals from {confirmVia === "moolre" ? "Moolre" : "Paystack"}?</h2>
        <p className="mt-1 text-[12.5px] text-muted-foreground">{confirmVia === "moolre"
          ? `Each waiting withdrawal gets "Pay with Moolre"${auto ? ", and auto-pay sends new ones from Moolre" : ""}. Moolre charges 1% (at least GH₵0.50), so we keep 50p on withdrawals up to GH₵50 and pay a little on ones above GH₵100.`
          : `Each waiting withdrawal gets "Pay with Paystack"${auto ? ", and auto-pay sends new ones from Paystack" : ""}. Paystack charges GH₵1 a payout.`}</p>
        <p className="mt-2 text-[12.5px] text-muted-foreground">Anything {viaName} is already sending carries on. Withdrawals already waiting are not paid by themselves.</p>
        <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" onClick={() => setConfirmVia(null)}>Cancel</Button><Button onClick={() => confirmVia && void setVia(confirmVia)}>Pay from {confirmVia === "moolre" ? "Moolre" : "Paystack"}</Button></div>
      </div>
    </Modal>
    <TopupModal open={topup} onClose={() => setTopup(false)} onDone={() => { setTopup(false); void load(); onChanged?.(); }} />
    <SendMoneyModal open={sending} balance={status?.balance ?? null} onClose={() => setSending(false)} onDone={() => { setSending(false); setSentKey((k) => k + 1); void load(); window.setTimeout(() => setSentKey((k) => k + 1), 20000); }} />
    <SentByYou refreshKey={sentKey} />
  </>;
}

function TopupModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(""); const [from, setFrom] = useState<TopupFrom | null>(null); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setAmount(""); setFrom(null); setNote(""); } }, [open]);
  const save = async () => {
    const a = topupAmount(amount);
    if (a.problem || a.amount == null) return toast.error(a.problem ?? "Enter the amount.");
    if (!from) return toast.error("Choose where the money came from.");
    setBusy(true);
    const { error } = await db().rpc("finance_paystack_topup", { p_amount: a.amount, p_from: from, p_note: note.trim() || null });
    setBusy(false);
    if (error) return toast.error(error.message.includes("not_allowed") ? "Master admin with two-step sign-in only." : error.message);
    toast.success(`Recorded ${formatGHS(a.amount)} into the Paystack balance.`); onDone();
  };
  return <Modal open={open} onClose={onClose} label="Record a Paystack top-up">
    <div className="w-[min(92vw,400px)] p-5">
      <h2 className="text-[16px] font-semibold text-foreground">Record a Paystack top-up</h2>
      <p className="mt-1 text-[12.5px] text-muted-foreground">Only after the money shows in the Paystack balance. This moves it in our books so Finance doesn't count it twice.</p>
      <div className="mt-3"><Field label="Amount (GH₵)"><input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="400" className={inputCls} /></Field></div>
      <div className="mt-3"><Field label="Where the money came from"><div className="flex gap-2">{TOPUP_FROM.map((x) => <button key={x.value} type="button" onClick={() => setFrom(x.value)} className={`flex-1 rounded-xl border px-2 py-2 text-[12.5px] ${from === x.value ? "border-primary/40 bg-primary/[0.1] text-foreground" : "border-white/10 text-muted-foreground"}`}>{x.label}</button>)}</div></Field></div>
      {from === "outside_funding" && <p className="mt-1 text-[11.5px] text-muted-foreground">Counted as money put into the business, like "Partner put in".</p>}
      <div className="mt-3"><Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="quiet" onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={() => void save()}>Record</Button></div>
    </div>
  </Modal>;
}

interface Preview {
  ok?: boolean; error?: string;
  payout?: { id: string; who: string; net: number; number: string; network: string | null; givenName: string | null };
  resolvedName?: string | null; nameMatches?: boolean | null; balance?: number | null; charge?: number; warnings?: string[]; problem?: string | null; canSend?: boolean;
}

export function PayWithPaystackModal({ payoutId, onClose, onDone }: { payoutId: string | null; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<Preview | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!payoutId) return;
    setP(null);
    void call<Preview>({ action: "preview", payoutId }).then(setP);
  }, [payoutId]);
  const send = async () => {
    if (!payoutId || !p?.resolvedName) return;
    setBusy(true);
    const r = await call<{ ok?: boolean; state?: string; note?: string }>({ action: "send", payoutId, confirmName: p.resolvedName });
    setBusy(false);
    const said = sendResultText(r);
    if (said.good) toast.success(said.text); else toast.error(said.text);
    onDone();
  };
  const net = p?.payout?.net ?? 0, charge = p?.charge ?? 1;
  const network = p?.payout?.network as keyof typeof NUMBER_NETWORK_LABEL | null | undefined;
  return <Modal open={payoutId !== null} onClose={onClose} label="Pay with Paystack">
    <div className="w-[min(92vw,420px)] p-5">
      <h2 className="text-[16px] font-semibold text-foreground">Pay with Paystack{p?.payout ? ` · ${formatGHS(net)}` : ""}</h2>
      {!p ? <p className="mt-3 text-[12.5px] text-muted-foreground">Asking Paystack who this MoMo number belongs to…</p>
        : p.error ? <p className="mt-3 text-[12.5px] text-danger">{p.error}</p>
        : <>
          <p className="mt-1 text-[12.5px] text-muted-foreground">{p.payout?.who}</p>
          <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
            <p className="text-[11px] text-faint-foreground">Paystack says this MoMo belongs to</p>
            <p className="mt-0.5 text-[17px] font-bold leading-tight text-foreground">{p.resolvedName ?? "Not found"}</p>
            <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">{p.payout?.number}{network && NUMBER_NETWORK_LABEL[network] ? ` · ${NUMBER_NETWORK_LABEL[network]}` : ""}</p>
            {p.resolvedName && <p className={`mt-2 flex items-center gap-1.5 text-[12px] font-semibold ${p.nameMatches ? "text-success" : "text-amber"}`}>
              {p.nameMatches ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              {p.payout?.givenName ? `Agent gave: ${p.payout.givenName}${p.nameMatches ? " · matches" : " · doesn't match"}` : "The agent gave no name to compare"}
            </p>}
          </div>
          {(p.warnings ?? []).filter((w) => !/name on the MoMo is not/i.test(w)).map((w) => <p key={w} className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber/10 px-2.5 py-1.5 text-[12px] font-semibold text-amber"><AlertTriangle size={14} className="mt-px shrink-0" />{w}</p>)}
          <dl className="mt-3 space-y-1 text-[12.5px]">
            <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Agent gets</dt><dd className="font-semibold tabular-nums text-foreground">{formatGHS(net)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Paystack charge (we pay)</dt><dd className="tabular-nums text-foreground">{formatGHS(charge)}</dd></div>
            {p.balance != null && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Paystack balance after</dt><dd className="tabular-nums text-foreground">{formatGHS(p.balance)} → {formatGHS(Math.max(0, p.balance - net - charge))}</dd></div>}
          </dl>
          {p.problem && <p className="mt-3 flex items-start gap-1.5 text-[12.5px] font-semibold text-danger"><XCircle size={14} className="mt-px shrink-0" />{p.problem}</p>}
        </>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>Cancel</Button>
        <Button disabled={!p?.canSend || busy} onClick={() => void send()}><Send size={14} />{busy ? "Sending…" : `Send ${formatGHS(net)}`}</Button>
      </div>
    </div>
  </Modal>;
}

/* Paystack asks the business owner for an OTP on every transfer until it is switched off (17 Dec 2026: on for this
   account, and no switch on its dashboard). Paystack texts the code to the owner; it is typed here, never in chat. */
function OtpOffBox({ offAt, onDone }: { offAt: string | null; onDone: () => void }) {
  const [step, setStep] = useState<"idle" | "code">("idle"); const [code, setCode] = useState(""); const [busy, setBusy] = useState(false); const [note, setNote] = useState<string | null>(null);
  if (offAt && step === "idle") return <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-success"><CheckCircle2 size={13} />Paystack's OTP for payouts is off.</p>;
  const start = async () => {
    setBusy(true); const r = await call<{ note?: string }>({ action: "otp_off_start" }); setBusy(false);
    if (r.error) return toast.error(r.error);
    setNote(r.note ?? "Paystack sent you a code."); setCode(""); setStep("code");
  };
  const finish = async () => {
    setBusy(true); const r = await call<{ note?: string }>({ action: "otp_off_finish", otp: code }); setBusy(false); setCode("");
    if (r.error) return toast.error(r.error);
    toast.success("Paystack's OTP for payouts is off."); setStep("idle"); onDone();
  };
  return <div className="mt-2 rounded-xl bg-amber/10 p-2.5 text-[12px] text-foreground">
    {step === "idle" ? <>
      <p className="font-semibold">Paystack asks you for an OTP on each payout</p>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">Turn it off so payouts go through without you. Paystack sends a code to your phone to confirm.</p>
      <Button size="sm" variant="ghost" className="mt-2" disabled={busy} onClick={() => void start()}>{busy ? "Asking Paystack…" : "Turn off Paystack's OTP"}</Button>
    </> : <>
      <p className="font-semibold">{note}</p>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">Type the code here. Don't send it to anyone.</p>
      <div className="mt-2 flex gap-2"><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" placeholder="Code" className={`${inputCls} max-w-[140px]`} /><Button size="sm" disabled={busy || code.length < 4} onClick={() => void finish()}>{busy ? "Turning off…" : "Turn off"}</Button><Button size="sm" variant="quiet" onClick={() => setStep("idle")}>Cancel</Button></div>
    </>}
  </div>;
}

const LINE_TONE: Record<PsTone, string> = { info: "bg-sky-500/10 text-sky-800", warn: "bg-amber/10 text-amber", bad: "bg-danger/10 text-danger" };

/** The Paystack line under a withdrawal, with Check now / Try Paystack again. */
export function PaystackStateLine({ state, message, payoutId, onRetry, onChanged, showRetry = true }: { state: string | null | undefined; message: string | null | undefined; payoutId: string; onRetry: () => void; onChanged: () => void; showRetry?: boolean }) {
  const [busy, setBusy] = useState(false); const [code, setCode] = useState("");
  const line = psLine(state, message);
  if (!line) return null;
  const finalize = async () => {
    setBusy(true);
    const r = await call<{ state?: string }>({ action: "otp_finalize", payoutId, otp: code });
    setBusy(false); setCode("");
    if (r.error) toast.error(r.error);
    else toast.success(r.state === "success" ? "Paid. The agent has been emailed." : "Paystack took the OTP. It shows Paid when Paystack confirms.");
    onChanged();
  };
  const resend = async () => {
    setBusy(true); const r = await call<{ note?: string }>({ action: "otp_resend", payoutId }); setBusy(false);
    if (r.error) toast.error(r.error); else toast.success(r.note ?? "Paystack sent a new code.");
  };
  const check = async () => {
    setBusy(true);
    const r = await call<{ state?: string; note?: string }>({ action: "check", payoutId });
    setBusy(false);
    if (r.error) toast.error(r.error);
    else toast.success(r.state === "success" ? "Paystack says paid." : r.state === "failed" || r.state === "reversed" ? "Paystack says it didn't go through." : r.note ?? "Paystack is still on it.");
    onChanged();
  };
  return <div className={`mt-2 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold ${LINE_TONE[line.tone]}`}>
    <p>{state === "otp" ? "Paystack is holding this payout for an OTP. Type the code Paystack sent you to send it now." : line.text}</p>
    {state === "otp" && <div className="mt-1.5 flex flex-wrap items-center gap-2"><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" placeholder="OTP" className={`${inputCls} h-9 max-w-[120px]`} /><Button size="sm" disabled={busy || code.length < 4} onClick={() => void finalize()}>Send with this OTP</Button><button type="button" disabled={busy} onClick={() => void resend()} className="underline underline-offset-2">New code</button></div>}
    {line.action === "check" && <button type="button" disabled={busy} onClick={() => void check()} className="mt-1 underline underline-offset-2">{busy ? "Checking…" : "Check now"}</button>}
    {line.action === "retry" && showRetry && <button type="button" onClick={onRetry} className="mt-1 underline underline-offset-2">Try Paystack again</button>}
  </div>;
}
