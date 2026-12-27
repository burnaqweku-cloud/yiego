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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Moolre's live balance (read inside the database: it needs Moolre's private key). Null when no fresh reading. */
export async function readMoolreBalance(): Promise<number | null> {
  let r = await db().rpc("admin_moolre_balance", { p_refresh: true });
  for (let i = 0; i < 6 && !r.error && r.data?.pending; i++) { await wait(1000); r = await db().rpc("admin_moolre_balance", { p_refresh: false }); }
  const d = r.data;
  if (r.error || !d?.ok || d.balance == null || !d.read_at || Date.now() - Date.parse(d.read_at) > 15 * 60 * 1000) return null;
  return Number(d.balance);
}
