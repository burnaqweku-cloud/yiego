import { paidWith, PAID_WITH_LABEL, PAID_WITH_NAME, type PaidOrder } from "@/lib/paymentMethod";

/* How an order was paid, on every order list the admin uses: PAYSTACK, KORA, MOOLRE or WALLET (5 Dec 2026, owner).
   Sits beside the supplier letter; nothing is shown for an order not paid yet. Admin only. */
const STYLE: Record<string, string> = {
  paystack: "bg-cyan-500/15 text-cyan-800",
  kora: "bg-indigo-500/15 text-indigo-800",
  moolre: "bg-orange-500/15 text-orange-800",
  wallet: "bg-emerald-500/15 text-emerald-800",
  flutterwave: "bg-yellow-500/20 text-yellow-800",
};

export default function PaymentBadge({ order, className = "" }: { order: PaidOrder; className?: string }) {
  const how = paidWith(order);
  if (!how) return null;
  return <span title={`Paid with ${PAID_WITH_NAME[how]}`} className={`inline-flex h-5 shrink-0 items-center rounded-full px-1.5 text-[10px] font-bold leading-none tracking-wide ${STYLE[how]} ${className}`}>{PAID_WITH_LABEL[how]}</span>;
}
