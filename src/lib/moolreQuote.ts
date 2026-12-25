import { adminDatabase } from "@/lib/admin-data";
import type { RefundQuote } from "@/lib/moolreSends";

/* The refund quote of a Moolre-paid order (phase1.admin_moolre_refund_quote, any admin): what they paid, what Moolre
   credited us, what a MoMo refund sends and Moolre's charge to send it. Null for an order not paid through Moolre. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

export interface MoolreQuote extends RefundQuote {
  moolre: boolean; reference?: string; payer?: string | null; network?: string | null; problem?: string | null;
  balance?: number | null; has_account?: boolean; paid_at?: string | null;
}

export async function readMoolreQuote(reference: string, customerPays = true): Promise<MoolreQuote | null> {
  const { data, error } = await db().rpc("admin_moolre_refund_quote", { p_reference: reference, p_customer_pays: customerPays });
  if (error || !data?.moolre) return null;
  const n = (v: unknown) => Number(v ?? 0);
  return { ...data, paid: n(data.paid), credited: n(data.credited), collection_charge: n(data.collection_charge), amount: n(data.amount), fee: n(data.fee),
    balance: data.balance == null ? null : n(data.balance), customer_pays: data.customer_pays !== false } as MoolreQuote;
}
