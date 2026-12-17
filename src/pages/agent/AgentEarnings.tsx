import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { formatGHS } from "@/lib/format";
import { fmt, p1, useAgent } from "@/components/agent/AgentShell";
import PayoutNumber, { payoutNetwork } from "@/components/agent/PayoutNumber";
import { NUMBER_NETWORK_LABEL } from "@/lib/numberNetwork";
import { agentPayoutLabel, canCancelPayout, cancelPayoutError } from "@/lib/payoutStatus";

export default function AgentEarnings() {
  const { agent, orders, payouts, plan, reload } = useAgent();
  const pendingOrders = orders.filter((o) => !["delivered", "refunded", "cancelled"].includes(o.status));
  const pending = pendingOrders.reduce((a, o) => a + Number(o.agent_margin ?? 0), 0);
  const [amount, setAmount] = useState(""); const [busy, setBusy] = useState(false);
  const network = payoutNetwork(agent.momo_network);
  // A saved number without its network can't be paid safely (owner, 9 Dec 2026), so withdrawing waits for it.
  const askNetwork = Boolean(agent.momo_number) && !network;
  const goToNetwork = () => document.getElementById("payout-number")?.scrollIntoView({ behavior: "smooth", block: "center" });
  const fee = (v: number) => plan ? Math.max(v * plan.payout_fee_rate, plan.payout_fee_minimum) : 0;
  const request = async () => {
    const v = Number(amount); if (!(v > 0)) return;
    setBusy(true); const { data, error } = await p1().rpc("agent_request_payout", { p_amount: v }); setBusy(false);
    if (error) { const m = String(error.message); toast.error(m.includes("momo_number_missing") ? "Add your MoMo number first (just above)." : m.includes("momo_network_missing") ? "Select your MoMo number network first (just above)." : m.startsWith("below_minimum") ? `Minimum is ${formatGHS(Number(m.split(":")[1]))}` : m.includes("insufficient") ? "Not enough earnings." : m.includes("already_pending") ? "You already have a withdrawal waiting." : m); return; }
    toast.success(`Requested. You'll receive ${formatGHS(Number((data as { net: number }).net))}.`); setAmount(""); void reload();
  };
  const [cancelling, setCancelling] = useState<string | null>(null);
  const cancel = async (p: { id: string; amount: number }) => {
    const sum = formatGHS(Number(p.amount));
    if (!window.confirm(`Cancel this withdrawal of ${sum}? The money goes back to your available earnings.`)) return;
    setCancelling(p.id); const { error } = await p1().rpc("agent_cancel_payout", { p_payout_id: p.id }); setCancelling(null);
    if (error) { toast.error(cancelPayoutError(String(error.message))); void reload(); return; }
    toast.success(`Withdrawal cancelled. ${sum} is back in your earnings.`); void reload();
  };
  return (
    <div className="space-y-3">
      <h1 className="font-display text-[22px] font-semibold text-foreground">Earnings</h1>
      <div className="rounded-3xl border border-primary/30 bg-gradient-to-br from-primary/25 via-primary/10 to-transparent p-5"><p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-primary-glow">Available to withdraw</p><p className="mt-1 text-[34px] font-semibold leading-none text-foreground">{formatGHS(Number(agent.earnings_balance))}</p>
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-background/60 px-3 py-2 text-[12px]"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber" /><span className="text-muted-foreground"><b className="text-foreground">{formatGHS(pending)} pending</b>{pendingOrders.length ? ` on ${pendingOrders.length} order${pendingOrders.length === 1 ? "" : "s"} still being delivered` : ""}. Your customer has paid; it's released to Available the moment the data lands. <Link to="/agent/help?a=available-vs-pending" className="text-primary-glow">How it works</Link></span></div>
        <p className="mt-2 px-1 text-[11.5px] text-faint-foreground">Your <Link to="/agent/buy" className="text-primary-glow">wallet balance</Link> is separate: it's money you top up to buy data at agent price, and it can't be withdrawn.</p></div>
      <PayoutNumber />
      <div className="onyx-panel rounded-2xl p-4">
        <p className="text-[13.5px] font-semibold text-foreground">Withdraw to MoMo</p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">Minimum {formatGHS(plan?.payout_minimum ?? 20)} · {plan && plan.payout_fee_rate > 0 ? <>fee {(plan.payout_fee_rate * 100).toFixed(0)}% (at least {formatGHS(plan.payout_fee_minimum)})</> : plan && plan.payout_fee_minimum > 0 ? <>{formatGHS(plan.payout_fee_minimum)} fee per withdrawal</> : "no withdrawal fee"} · to {agent.momo_number ? `${agent.momo_number}${network ? ` (${NUMBER_NETWORK_LABEL[network]})` : ""}` : "— add your MoMo number above"} · <Link to="/agent/help?a=withdrawing" className="text-primary-glow">How withdrawals work</Link></p>
        {askNetwork ? (
          <button type="button" onClick={goToNetwork} className="onyx-btn-primary mt-3 w-full px-4 py-2.5 text-[13.5px]">Select your MoMo number network</button>
        ) : (
          <div className="mt-3 flex gap-2"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" className="onyx-field flex-1" /><button type="button" onClick={() => void request()} disabled={busy || !agent.momo_number} className="onyx-btn-primary px-4 py-2 text-[13px] disabled:opacity-50">Withdraw</button></div>
        )}
        {!askNetwork && Number(amount) > 0 && plan && <p className="mt-2 text-[12px] text-faint-foreground">{fee(Number(amount)) > 0 ? <>Fee {formatGHS(fee(Number(amount)))} · you receive </> : "You receive "}<b className="text-foreground">{formatGHS(Number(amount) - fee(Number(amount)))}</b></p>}
        <p className="mt-2 text-[12px] text-faint-foreground">Changed your mind? You can cancel a withdrawal while it says waiting.</p>
      </div>
      <div className="onyx-panel rounded-2xl p-3">
        <p className="px-1 text-[13px] font-semibold text-foreground">Withdrawals</p>
        <ul className="mt-1 divide-y divide-white/[0.06]">{payouts.length === 0 && <li className="py-6 text-center text-[13px] text-muted-foreground">No withdrawals yet.</li>}{payouts.map((p) => <li key={p.id} className="flex items-center justify-between py-2.5"><div><p className="text-[13px] text-foreground">{formatGHS(Number(p.amount))} <span className="text-faint-foreground">− fee {formatGHS(Number(p.fee))}</span></p><p className="text-[11px] text-faint-foreground">{fmt(p.created_at)}{p.note ? ` · ${p.note}` : ""}</p></div><div className="flex shrink-0 flex-col items-end gap-0.5 pl-3"><span className={`text-[12px] font-semibold ${p.status === "paid" ? "text-primary-glow" : p.status === "rejected" ? "text-danger" : p.status === "cancelled" ? "text-muted-foreground" : "text-amber"}`}>{p.status === "paid" ? `paid ${formatGHS(Number(p.net))}` : agentPayoutLabel(p.status)}</span>{canCancelPayout(p.status) && <button type="button" onClick={() => void cancel(p)} disabled={cancelling !== null} className="text-[12px] font-semibold text-muted-foreground underline underline-offset-2 disabled:opacity-50">{cancelling === p.id ? "Cancelling…" : "Cancel"}</button>}</div></li>)}</ul>
      </div>
    </div>
  );
}
