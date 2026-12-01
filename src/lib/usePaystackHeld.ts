import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { paystackHoldingsSchema } from "@/lib/paystackHoldings";
import { paystackHeld, scheduledCutoff, withoutForeignPaystackPayouts, type PaystackHeld, type RefundItem } from "@/lib/financeV2";
import { adminDatabase } from "@/lib/admin-data";

const refundsSchema = z.object({ ok: z.boolean(), items: z.array(z.object({ id: z.union([z.number(), z.string()]), status: z.string(), amount: z.number(), deducted: z.number(), created: z.string().nullable().optional() })) });
const schema = paystackHoldingsSchema.extend({ refunds_not_fully_deducted: refundsSchema.optional() });
const foreignSchema = z.object({ cutoff: z.string(), net: z.number().finite(), scheduled_ids: z.array(z.union([z.number(), z.string()])) });
export type HeldReading = z.infer<typeof schema>;

type ForeignRpc = { rpc: (f: string, a: object) => PromiseLike<{ data: unknown; error: unknown }> };

/** Reads Paystack directly (admin-protected, read-only). held is null whenever any part is incomplete. */
export function usePaystackHeld(enabled: boolean) {
  const [reading, setReading] = useState<HeldReading | null>(null);
  const [held, setHeld] = useState<PaystackHeld | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const res = await supabase.functions.invoke("paystack-holdings", { body: {} });
      if (res.error) throw new Error("unavailable");
      const parsed = schema.parse(res.data);
      // When was each refunded payment received? Needed so refunds on unscheduled money aren't subtracted twice.
      const ids = (parsed.refunds_not_fully_deducted?.items ?? []).map((r) => String(r.id));
      const paidAt: Record<string, string> = {};
      if (ids.length) {
        const db = adminDatabase() as unknown as { from: (t: string) => any };
        const { data, error } = await db.from("orders").select("refund_reference, paid_at").in("refund_reference", ids);
        if (error) throw new Error("unavailable");
        for (const o of (data ?? []) as { refund_reference: string | null; paid_at: string | null }[]) if (o.refund_reference && o.paid_at) paidAt[o.refund_reference] = o.paid_at;
      }
      // Other businesses share Paystack's account-wide pending figure and can appear in scheduled payouts.
      // The admin-only reading identifies both; fail closed if either part is unavailable.
      const db = adminDatabase() as unknown as ForeignRpc;
      const readForeign = async (cutoff: string | null) => {
        const result = await db.rpc("admin_paystack_foreign_pending", { p_cutoff: cutoff });
        if (result.error) throw new Error("unavailable");
        return foreignSchema.parse(result.data);
      };
      const first = await readForeign(null);
      const ownReading = withoutForeignPaystackPayouts<HeldReading>(parsed, first.scheduled_ids);
      let foreignNet = first.net;
      const ownCutoff = scheduledCutoff(ownReading);
      if (ownCutoff && Date.parse(ownCutoff) !== Date.parse(first.cutoff)) foreignNet = (await readForeign(ownCutoff)).net;
      setReading(ownReading); setHeld(paystackHeld(ownReading as Parameters<typeof paystackHeld>[0], paidAt, foreignNet));
    } catch { setReading(null); setHeld(null); setFailed(true); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);
  return { reading, held, loading, failed, load, refunds: (reading?.refunds_not_fully_deducted?.items ?? []) as RefundItem[] };
}
