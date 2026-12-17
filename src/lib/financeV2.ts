import type { PaystackHoldings } from "@/lib/paystackHoldings";

/* Rebuilt finance rules (approved 2026-10-24):
   profit = bank + Paystack (scheduled after deductions + not yet scheduled − Paystack refunds not yet taken back)
          + suppliers − everything owed − partner capital.
   Bank movements (top-ups incl. charges, spending, capital in/out, agent payouts) are booked by existing ledger RPCs;
   wallet refunds only move money between debts and never touch the bank. */

export interface Line { code: string; name: string; amount: number }
export interface PaystackHeld { scheduledGross: number; scheduledFees: number; scheduledNet: number; notYetScheduled: number; refundsNotTakenBack: number; total: number;
  /** Refund id → when its payment was received, for refunds on money not yet scheduled: Paystack already took them out of
   *  "Not yet scheduled", so they are not subtracted again (shown as such on the Paystack page). */
  alreadyOut: Record<string, string>;
  /** Not-yet-scheduled money that belongs to another business on the same Paystack account (e.g. Accra Life), left out. */
  notOurs: number }

const r2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => r2(xs.reduce((a, b) => a + Math.round(b * 100), 0) / 100);

export type RefundItem = { id: number | string; status: string; amount: number; deducted: number; created?: string | null };

/** Paystack's own figure. Returns null if any part of the reading is missing, so profit never falls back to a guess.
 *  originalPaidAt maps refund id → when the refunded payment was received. A refund on a payment received on or after the
 *  newest scheduled payout's date is on not-yet-scheduled money: Paystack already removes it from pending_transfers
 *  (verified live 30 Oct 2026), so it must not be subtracted again. Unknown payment dates keep the old (subtract) rule. */
export function paystackHeld(reading: PaystackHoldings & { refunds_not_fully_deducted?: { ok: boolean; items: RefundItem[] } }, originalPaidAt: Record<string, string> = {}, notOurs = 0): PaystackHeld | null {
  if (!reading.totals.ok) return null;
  const pending = reading.totals.pending_by_currency?.find((c) => c.currency === "GHS")?.amount;
  if (pending == null) return null;
  if (!reading.settlements.length || !reading.settlements.every((g) => g.ok && g.complete)) return null;
  const refunds = reading.refunds_not_fully_deducted;
  if (!refunds?.ok) return null;
  const seen = new Map<string, PaystackHoldings["settlements"][number]["not_yet_paid"][number]>();
  for (const g of reading.settlements) for (const p of g.not_yet_paid) if (p.currency === "GHS" && ["pending", "processing"].includes(p.status.toLowerCase())) seen.set(String(p.id), p);
  const payouts = [...seen.values()];
  const scheduledNet = sum(payouts.map((p) => p.net));
  const scheduledGross = sum(payouts.map((p) => p.gross));
  const cutoffs = payouts.map((p) => (p.date ? Date.parse(p.date) : NaN)).filter((t) => Number.isFinite(t));
  const cutoff = cutoffs.length ? Math.max(...cutoffs) : null;
  const alreadyOutOfPending = (x: RefundItem) => {
    const paid = originalPaidAt[String(x.id)];
    return cutoff != null && !!paid && Date.parse(paid) >= cutoff;
  };
  const alreadyOut: Record<string, string> = {};
  for (const x of refunds.items) if (alreadyOutOfPending(x)) alreadyOut[String(x.id)] = originalPaidAt[String(x.id)];
  const refundsNotTakenBack = sum(refunds.items.filter((x) => !["failed", "reversed"].includes(String(x.status).toLowerCase()) && !alreadyOutOfPending(x)).map((x) => Math.max(0, x.amount - x.deducted)));
  const ours = r2(Math.max(0, pending - Math.max(0, notOurs)));
  return { scheduledGross, scheduledFees: r2(scheduledGross - scheduledNet), scheduledNet, notYetScheduled: ours, refundsNotTakenBack, total: r2(scheduledNet + ours - refundsNotTakenBack), alreadyOut, notOurs: r2(pending - ours) };
}

/** Remove other businesses' scheduled payouts before any totals or refund cutoffs are calculated. */
export function withoutForeignPaystackPayouts<T extends PaystackHoldings>(reading: T, foreignIds: (number | string)[]): T {
  const ids = new Set(foreignIds.map(String));
  return { ...reading, settlements: reading.settlements.map((group) => ({ ...group, not_yet_paid: group.not_yet_paid.filter((payout) => !ids.has(String(payout.id))) })) };
}

/** Newest scheduled (unpaid) payout date: charges received from then on are still in pending_transfers. */
export function scheduledCutoff(reading: PaystackHoldings): string | null {
  const ts = reading.settlements.flatMap((g) => g.not_yet_paid).filter((p) => p.currency === "GHS" && p.date).map((p) => Date.parse(String(p.date))).filter(Number.isFinite);
  return ts.length ? new Date(Math.max(...ts)).toISOString() : null;
}

/** "Paid today" / "Paid 21 Nov" (Ghana time) for a refund on money not yet scheduled. */
export function refundPaidLabel(paidAt: string, now: Date = new Date()) {
  const day = (d: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Accra" }).format(d);
  const paid = new Date(paidAt);
  return day(paid) === day(now) ? "Paid today" : `Paid ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Accra" }).format(paid)}`;
}

export function financeProfit(input: { bank: number; paystack: number; paystackBalance?: number; kora?: number; moolre?: number; suppliers: Line[]; owed: Line[]; capital: number }) {
  const supplierTotal = sum(input.suppliers.map((s) => s.amount));
  const owedTotal = sum(input.owed.map((s) => s.amount));
  // Kora and Moolre: each provider's own live balance, replacing (not adding to) kora_held / moolre_held.
  // The Paystack balance (17 Dec 2026, topped up to pay agents) is Paystack's live figure, replacing book paystack_balance.
  const have = sum([input.bank, input.paystack, input.paystackBalance ?? 0, input.kora ?? 0, input.moolre ?? 0, supplierTotal]);
  return { supplierTotal, owedTotal, have, profit: r2(have - owedTotal - input.capital) };
}

/** Display-only estimate: assumes unscheduled collections are gross. Never deduct scheduled fees or refunds again. */
export function estimateProfitAfterPendingFees(profit: number, notYetScheduled: number) {
  const pendingFees = r2(Math.max(0, notYetScheduled) * 0.02);
  return { pendingFees, profit: r2(profit - pendingFees) };
}

export type InFlightOrder = {
  amount: number | string;
  cost_amount: number | string | null;
  agent_margin?: number | string | null;
  parent_margin?: number | string | null;
  supplier_purchase_id?: string | null;
  supplier_order_reference?: string | null;
  supplier_status?: string | null;
  supplier_cost_in_assets?: boolean;
  pending_fee?: number;
  status?: string | null;
  admin_resolution_status?: string | null;
};

/* Healthy in-progress = paid, still with the supplier and waiting to be delivered, with nothing waiting on a human.
 * A verification hold, a supplier rejection under review or a wrong-network order is never counted:
 * any of them can still end up refunded, so their margin is not ours to promise. */
const DELIVERING = ["paid", "processing", "pending_supplier"];
// "processing" is only the neutral customer-facing marker (set on retries), not a hold.
export const isHealthyInFlight = (o: InFlightOrder) => DELIVERING.includes(String(o.status ?? ""))
  && (!o.admin_resolution_status || o.admin_resolution_status === "processing")
  && Boolean(o.supplier_purchase_id || o.supplier_order_reference)
  && ["pending", "processing", "queued", "accepted", "ongoing", "in_progress", "in progress"].includes(String(o.supplier_status ?? "").toLowerCase());

/** Display-only breakdown of the money still on its way to customers.
 * Orders without a recorded supplier cost contribute nothing — never guess a cost. */
export function inFlightBreakdown(orders: InFlightOrder[]) {
  const healthy = orders.filter(isHealthyInFlight);
  const costed = healthy.filter((o) => o.cost_amount != null);
  const held = orders.filter((o) => !isHealthyInFlight(o));
  const hold = (kind: string) => held.filter((o) => o.admin_resolution_status === kind).length;
  const verification = hold("awaiting_verification");
  const wrongNetwork = hold("wrong_network");
  return {
    counted: costed.length,
    // Simulate delivery: release delivery + deferred fee liabilities, create agent debts,
    // and deduct supplier cost ONLY when main assets use the undeducted book float.
    deliveryIncrease: sum(costed.map((o) => Number(o.amount) + Number(o.pending_fee ?? 0)
      - Number(o.agent_margin ?? 0) - Number(o.parent_margin ?? 0)
      - (o.supplier_cost_in_assets ? 0 : Number(o.cost_amount)))),
    missingCost: healthy.length - costed.length,
    verification,
    wrongNetwork,
    review: held.length - verification - wrongNetwork,
  };
}

/** Display-only: what the main profit becomes if every healthy in-progress order delivers. */
export function profitIfAllDeliver(profit: number, orders: InFlightOrder[]) {
  const b = inFlightBreakdown(orders);
  return { profit: r2(profit + b.deliveryIncrease), ...b };
}
