/* Money sent from the Moolre wallet (25 Dec 2026, owner: "I can do everything from my own admin panel"): refunds of
   Moolre-paid orders to the customer's MoMo, and "Send money" to any MoMo number. The database decides everything
   (phase1.admin_moolre_*); these are the same rules for the screen, so it can show the right amounts before asking.
   Owner, 25 Dec 2026: "build it in a way whereby the charges comes from their money", so a refund by default sends
   what Moolre credited us minus Moolre's charge to send it; "Us" sends everything they paid. */

import { purposeLabel, type SendPurpose } from "@/lib/paystackSends";

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Moolre's charge to send money: 1%, at least GH₵0.50, at most GH₵5 (phase1.moolre_send_fee). */
export function moolreSendFee(amount: number): number {
  return Math.min(5, Math.max(0.5, r2((Number.isFinite(amount) ? amount : 0) * 0.01)));
}

/** The largest amount that, with Moolre's charge to send it, fits in the total (phase1.moolre_send_amount_within). */
export function moolreAmountWithin(total: number): number {
  if (!Number.isFinite(total) || total <= 0.5) return 0;
  let a = r2(total - moolreSendFee(total));
  while (r2(a + 0.01) + moolreSendFee(r2(a + 0.01)) <= total + 1e-9) a = r2(a + 0.01);
  while (a > 0 && a + moolreSendFee(a) > total + 1e-9) a = r2(a - 0.01);
  return Math.max(a, 0);
}

export const MOOLRE_SENT_HISTORY_PATH = "/admin/agents/payouts/moolre-sent";
export const MOOLRE_SEND_MIN = 1;
export const MOOLRE_SEND_MAX = 20000;

export type MoolreSendState = "sending" | "pending" | "unclear" | "success" | "failed";
export const MOOLRE_STATE: Record<MoolreSendState, { label: string; tone: "good" | "warn" | "bad" }> = {
  sending: { label: "Sending", tone: "warn" },
  pending: { label: "Sending", tone: "warn" },
  unclear: { label: "Checking", tone: "warn" },
  success: { label: "Paid", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
};
export const isOpenSend = (s: string) => s === "sending" || s === "pending" || s === "unclear";

/** A refund row says "Refunded" when paid; everything else uses the usual words. */
export function moolreStateOf(state: string, purpose: string): { label: string; tone: "good" | "warn" | "bad" } {
  const st = MOOLRE_STATE[state as MoolreSendState] ?? MOOLRE_STATE.pending;
  return state === "success" && purpose === "refund" ? { ...st, label: "Refunded" } : st;
}

export interface MoolreSendForm { number: string; network: string | null; amount: string; purpose: SendPurpose | null; supplier: string | null; note: string }

/** The first thing to fix on the Moolre "Send money" form, or null when the name can be checked. */
export function moolreSendProblem(f: MoolreSendForm, balance: number | null): string | null {
  const d = f.number.replace(/\D/g, "");
  const local = d.startsWith("233") && d.length === 12 ? `0${d.slice(3)}` : d.length === 9 ? `0${d}` : d;
  if (!/^0[2-5]\d{8}$/.test(local)) return "Type a 10-digit MoMo number, like 0241234567.";
  if (!f.network) return "Choose the network of the MoMo number.";
  const t = f.amount.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t) || Number(t) <= 0) return "Type the amount, like 50 or 50.50.";
  const amount = Number(t);
  if (amount < MOOLRE_SEND_MIN) return "The smallest amount Moolre sends is GH₵1.";
  if (amount > MOOLRE_SEND_MAX) return "Send at most GH₵20,000 at a time.";
  if (!f.purpose) return "Choose what the money is for.";
  if (f.purpose === "supplier_topup" && !f.supplier) return "Choose the supplier.";
  if ((f.purpose === "expense" || f.purpose === "owner_withdrawal") && f.note.trim().length < 3) return "Add a short note saying what it was for.";
  if (balance != null && amount + moolreSendFee(amount) > balance + 1e-9) return `The Moolre balance is GH₵${balance.toFixed(2)}. That isn't enough for this and Moolre's charge.`;
  return null;
}

/** Why a Moolre-paid order can't be refunded to MoMo right now (phase1.moolre_refund_problem). */
export function refundProblemText(problem: string | null | undefined): string | null {
  switch (problem) {
    case null: case undefined: case "": return null;
    case "not_paid": return "This order was never paid.";
    case "order_delivered": return "This order was delivered. There is nothing to refund.";
    case "order_refunded": case "already_refunded": return "This order is already refunded.";
    case "order_cancelled": return "This order is cancelled.";
    case "wallet_paid": return "This order was paid from the wallet, not Moolre.";
    case "with_supplier": return "The supplier still has this order. Wait for the supplier's answer before refunding.";
    case "order_busy": return "This order is being sent or refunded right now. Try again in a few minutes.";
    case "refund_in_progress": return "A Moolre refund for this order is already on its way.";
    default: return "This order can't be refunded to MoMo right now.";
  }
}

/** What a send from Moolre was for, in words. */
export function moolrePurposeLabel(purpose: string): string {
  if (purpose === "refund") return "Refund";
  if (purpose === "agent_payout") return "Agent payout";
  return purposeLabel(purpose);
}

/** Does Moolre's name for the number share a real word with the name the agent typed? null when the agent gave none.
 *  Same rule as phase1.payout_names_match and namesMatch in agent-payout-paystack/rules.ts. */
export function namesMatch(resolved: string | null | undefined, given: string | null | undefined): boolean | null {
  const words = (n: string | null | undefined) => String(n ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  const g = words(given);
  if (!g.length) return null;
  const r = new Set(words(resolved));
  return g.some((w) => r.has(w));
}

/** Agent withdrawals paid from Moolre (27 Dec 2026, owner): the agent's fee is ours, Moolre's charge is our cost. */
export function payoutKeep(fee: number, net: number): number {
  return Math.round((fee - moolreSendFee(net)) * 100) / 100;
}

/** The line under a withdrawal Moolre has (agent_payouts.send_via = 'moolre'). */
export function moolrePayoutLine(state: string | null | undefined, message?: string | null): { tone: "info" | "warn" | "bad"; text: string } | null {
  const why = message?.trim() ? message.trim().replace(/\.$/, "") : "";
  switch (state) {
    case "sending": case "pending": return { tone: "info", text: "Moolre is sending it. It shows Paid when Moolre confirms." };
    case "held": return { tone: "warn", text: `Auto-pay left this one for you${why ? `: ${why}` : ""}.` };
    case "failed": return { tone: "bad", text: `Moolre couldn't pay it${why ? `: ${why}` : ""}. Nothing left the Moolre balance.` };
    default: return null;
  }
}

/** The server's refusal in plain words. Codes come from phase1.admin_moolre_* (e.g. "balance_low:12.40"). */
export function moolreErrorText(message: string | null | undefined): string {
  const m = String(message ?? "");
  const after = (code: string) => { const i = m.indexOf(`${code}:`); return i < 0 ? null : m.slice(i + code.length + 1).trim().split(/\s/)[0]; };
  const money = (v: string | null) => (v != null && Number.isFinite(Number(v)) ? `GH₵${Number(v).toFixed(2)}` : null);
  if (m.includes("not_refundable:")) return refundProblemText(after("not_refundable")) ?? "This order can't be refunded right now.";
  if (m.includes("balance_low")) { const b = money(after("balance_low")); return `The Moolre balance${b ? ` is ${b}. That` : ""} isn't enough for this and Moolre's charge.`; }
  if (m.includes("amount_changed")) { const a = money(after("amount_changed")); return `The refund amount changed${a ? ` to ${a}` : ""}. Check it again before sending.`; }
  if (m.includes("not_allowed")) return "Only the master admin with the two-step sign-in can send money from Moolre.";
  if (m.includes("name_not_checked")) return "Check the name again first. A name check lasts 15 minutes.";
  if (m.includes("duplicate_recent")) return "You sent this amount to this number in the last 3 minutes. Check Sent from Moolre before sending again.";
  if (m.includes("too_many_checks")) return "Too many name checks in the last hour. Try again later.";
  if (m.includes("moolre_not_set_up")) return "Moolre isn't set up on the server.";
  if (m.includes("bad_number")) return "That isn't a Ghana MoMo number.";
  if (m.includes("bad_network")) return "Choose the network of the MoMo number.";
  if (m.includes("bad_amount")) return "Send between GH₵1 and GH₵20,000.";
  if (m.includes("bad_purpose")) return "Choose what the money is for.";
  if (m.includes("bad_supplier")) return "Choose the supplier.";
  if (m.includes("note_required")) return "Add a short note saying what it was for.";
  if (m.includes("not_moolre_paid")) return "This order wasn't paid through Moolre.";
  if (m.includes("nothing_to_send")) return "There is nothing left to send after Moolre's charges.";
  if (m.includes("order_not_found")) return "Order not found.";
  if (m.includes("moolre_sends_one_refund_per_order")) return "A Moolre refund for this order is already on its way.";
  if (m.includes("payout_not_open")) return "This withdrawal is no longer waiting.";
  if (m.includes("with_paystack")) return "Paystack has this withdrawal. Wait for Paystack to finish.";
  if (m.includes("with_moolre") || m.includes("moolre_sends_one_payout")) return "Moolre is already sending this withdrawal.";
  if (m.includes("network_missing")) return "The agent hasn't chosen the network of the MoMo number.";
  if (m.includes("bad_via")) return "Choose Paystack or Moolre.";
  return m || "No answer from the server. Nothing was sent.";
}

/** The lines of a refund quote, in the order the dialog shows them. */
export interface RefundQuote { paid: number; credited: number; collection_charge: number; amount: number; fee: number; customer_pays: boolean }
export function refundLines(q: RefundQuote): { label: string; amount: number; note?: string; strong?: boolean }[] {
  const off = q.customer_pays ? "taken off" : "paid by us";
  const lines: { label: string; amount: number; note?: string; strong?: boolean }[] = [{ label: "They paid", amount: q.paid }];
  if (q.collection_charge > 0) lines.push({ label: "Moolre's charge when they paid", amount: q.collection_charge, note: off });
  lines.push({ label: "Moolre's charge to send it", amount: q.fee, note: off });
  lines.push({ label: "They get", amount: q.amount, strong: true });
  return lines;
}
