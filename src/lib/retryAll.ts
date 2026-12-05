/* "Retry all" on Orders received → Waiting to deliver → Number check (5 Dec 2026, owner: "retry each of them one by
   one and securely ... there should be no duplicates"). The rules live here so they can be tested:

   - Each order is read again from the database just before it is sent, and only sent while it is still a paid order the
     supplier refused because it could not check the number (nothing charged, no supplier reference, not on hold, not
     locked by a send in progress). Anything else is skipped, never sent.
   - Orders go one at a time: the next is only sent after the server has answered the one before, with a short gap.
   - The run stops on the first answer we cannot read (network error, server error): we cannot know whether that order
     reached the supplier, so nothing more is sent until a person has looked. It also stops when the supplier says it has
     no money, because every order after it would be refused the same way.
   - The server's own guards still apply to every send (admin-order-action retry → sendGuard: one send at a time per
     order, never a second purchase while an earlier one may be alive). */

export const NUMBER_CHECK = /^number_check_unavailable/i;
export const NO_MONEY = /insufficient (wallet )?balance|insufficient funds|low balance/i;
/** Pause between two sends, so the supplier never gets a burst. */
export const RETRY_ALL_GAP_MS = 3000;

export interface FreshOrder {
  status: string; payment_status: string | null; failure_reason: string | null;
  supplier_order_reference: string | null; supplier_purchase_id: string | null;
  admin_resolution_status: string | null; send_lock_until: string | null;
}

/** Still safe to send again right now? null = yes, otherwise why it is skipped. */
export function whyNotRetry(o: FreshOrder | null, now: number = Date.now()): string | null {
  if (!o) return "not found";
  if (o.payment_status !== "succeeded") return "not paid";
  if (o.status !== "failed_needs_review") return `now ${o.status.replace(/_/g, " ")}`;
  if (!NUMBER_CHECK.test(o.failure_reason ?? "")) return "no longer a number check refusal";
  if (o.supplier_order_reference || o.supplier_purchase_id) return "has a supplier reference";
  if (o.admin_resolution_status === "awaiting_verification") return "on MTN verification hold";
  if (o.send_lock_until && Date.parse(o.send_lock_until) > now) return "a send is already in progress";
  return null;
}

export type RetryAnswer = { error?: { message?: string } | null; data?: { error?: string; result?: { status?: string; reason?: string } } | null };
export type RetryOutcome =
  | { kind: "sent"; status: string }
  | { kind: "refused"; reason: string }
  | { kind: "not_sent"; reason: string }
  | { kind: "stop"; reason: string };

/** What the server's answer means for the run. */
export function readRetryAnswer(r: RetryAnswer): RetryOutcome {
  if (r.error) return { kind: "stop", reason: r.error.message || "no answer from the server" };
  if (!r.data) return { kind: "stop", reason: "empty answer from the server" };
  const reason = String(r.data.result?.reason ?? r.data.error ?? "");
  if (NO_MONEY.test(reason)) return { kind: "stop", reason: "the supplier has no money" };
  if (r.data.error) return { kind: "not_sent", reason: r.data.error };
  const status = String(r.data.result?.status ?? "");
  if (!status) return { kind: "stop", reason: "unclear answer from the server" };
  if (status.startsWith("failed")) return { kind: "refused", reason: (reason || "refused").replace(/_/g, " ") };
  return { kind: "sent", status };
}

export interface RetryAllSummary { sent: number; refused: number; skipped: number; stopped: string | null }
export const summaryLine = (s: RetryAllSummary) => {
  const parts = [`${s.sent} sent`, s.refused ? `${s.refused} refused again` : "", s.skipped ? `${s.skipped} skipped` : ""].filter(Boolean).join(" · ");
  return s.stopped ? `${parts}. Stopped: ${s.stopped}` : parts;
};
