/* Which way an order was paid (5 Dec 2026, owner: "so we can know which payment took an order, Kora, Moolre or
   Paystack"). The order's own record says: a wallet debit (wallet_ledger_entry_id) means the wallet, whatever
   payment_provider says (some wallet orders still carry "paystack" from the checkout they started); otherwise the
   gateway in payment_provider. Unpaid orders have no payment yet, so they get no badge. */
export type PaidWith = "wallet" | "paystack" | "kora" | "moolre" | "flutterwave";

export interface PaidOrder { paid_at?: string | null; wallet_ledger_entry_id?: string | null; payment_provider?: string | null }

const GATEWAYS: PaidWith[] = ["paystack", "kora", "moolre", "flutterwave"];

export function paidWith(o: PaidOrder): PaidWith | null {
  if (!o.paid_at) return null;
  if (o.wallet_ledger_entry_id) return "wallet";
  const p = String(o.payment_provider ?? "").toLowerCase() as PaidWith;
  return GATEWAYS.includes(p) ? p : null;
}

/** What the badge says, in capitals as the owner asked. */
export const PAID_WITH_LABEL: Record<PaidWith, string> = { wallet: "WALLET", paystack: "PAYSTACK", kora: "KORA", moolre: "MOOLRE", flutterwave: "FLUTTERWAVE" };
/** The same in words, for detail rows. */
export const PAID_WITH_NAME: Record<PaidWith, string> = { wallet: "Wallet", paystack: "Paystack", kora: "Kora", moolre: "Moolre", flutterwave: "Flutterwave" };
