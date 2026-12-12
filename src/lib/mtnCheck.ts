import { supabase } from "@/integrations/supabase/client";
import { getHostSlug, isStoreHost } from "@/lib/storeHost";

/* MTN number check against our supplier's approved list. Public, no login, no limits. */
export type CheckStatus = "approved" | "not_approved" | "unapproved" | "blocked" | "not_enforced" | "invalid" | "not_mtn" | "checking";
export interface CheckResult { msisdn: string; status: CheckStatus; message: string | null; submitted: string | null }
export interface SubmitOutcome { msisdn: string; outcome: "submitted" | "submitted_unconfirmed" | "already_submitted" | "already_approved" | "blocked" | "try_later" | "limit_reached" | "checking" | "verify_on_order"; message?: string | null }

const MTN = ["024", "025", "053", "054", "055", "059"];
export const normalizeGh = (v: string) => { const d = v.replace(/\D/g, ""); return d.startsWith("233") ? `0${d.slice(3)}` : d; };
export const isValidGh = (n: string) => /^0\d{9}$/.test(n);
export const isMtn = (n: string) => isValidGh(n) && MTN.includes(n.slice(0, 3));

export async function checkNumbers(numbers: string[]): Promise<CheckResult[]> {
  return (await checkNumbersFull(numbers)).results;
}
export async function checkNumbersFull(numbers: string[]): Promise<{ results: CheckResult[]; canSubmit: boolean }> {
  const { data, error } = await supabase.functions.invoke<{ results: CheckResult[]; submit?: boolean }>("check-mtn-number", { body: { action: "check", numbers, v: 2 } });
  if (error || !data) throw new Error(error?.message ?? "check_failed");
  return { results: data.results, canSubmit: data.submit !== false };
}
/* Which store a submitted number came from (17 Nov 2026), so a later "your number is verified" text can carry that
   store's own address instead of ours: a store page (/s/<slug>, or a store's own address), or an agent's dashboard
   (the agent's store, set by AgentShell). null = our own site. */
let dashboardStore: string | null = null;
export const setCheckStore = (slug: string | null) => { dashboardStore = slug; };
export function currentCheckStore(path = typeof window === "undefined" ? "/" : window.location.pathname, storeHost = isStoreHost()): string | null {
  const m = path.match(/^\/s\/([a-z0-9]+(?:-[a-z0-9]+)*)/i);
  if (m) return m[1].toLowerCase();
  if (path === "/agent" || path.startsWith("/agent/")) return dashboardStore;
  return storeHost ? getHostSlug() : null;
}
export async function submitNumbers(numbers: string[], source: "shop" | "checker" | "checker_bulk" | "checkout"): Promise<SubmitOutcome[]> {
  const { data, error } = await supabase.functions.invoke<{ outcomes: SubmitOutcome[] }>("check-mtn-number", { body: { action: "submit", numbers, source, store: currentCheckStore(), v: 2 } });
  if (error || !data) throw new Error(error?.message ?? "submit_failed");
  return data.outcomes;
}

/* Wording shared by every screen. */
export const STATUS_COPY: Record<CheckStatus, { tone: "ok" | "wait" | "bad"; title: string; text: string }> = {
  checking: { tone: "wait", title: "Being checked", text: "MTN is checking this number right now. This usually takes a few minutes. Check again shortly." },
  approved: { tone: "ok", title: "Approved", text: "MTN accepts bundles to this number straight away, with no verification wait." },
  not_enforced: { tone: "ok", title: "Approved", text: "MTN accepts bundles to this number straight away, with no verification wait." },
  not_approved: { tone: "wait", title: "Not yet approved", text: "You can still buy. MTN will verify this number first, which can take a few weeks. After that, orders to it go through without the wait." },
  unapproved: { tone: "wait", title: "Verification pending with MTN", text: "This number is already with MTN for verification. You can still buy; your order delivers once MTN approves it." },
  blocked: { tone: "bad", title: "Blocked", text: "Our supplier can't send bundles to this number." },
  not_mtn: { tone: "bad", title: "Not an MTN number", text: "This check is for MTN numbers (024, 025, 053, 054, 055, 059)." },
  invalid: { tone: "bad", title: "Not a valid number", text: "Enter a 10-digit Ghana number starting with 0." },
};
export const SUBMIT_COPY: Record<SubmitOutcome["outcome"], string> = {
  checking: "This number is being checked right now. This usually takes a few minutes. Check again shortly.",
  verify_on_order: "Nothing to submit. MTN verifies this number with your first order. You can buy now: if MTN needs to verify it, the order waits and delivers once MTN approves it, which can take a few weeks.",
  submitted: "Submitted. MTN can take a few weeks to approve. Once approved, orders to this number go through without the verification wait.",
  submitted_unconfirmed: "Submitted to our supplier. If MTN approves it, orders to this number will go through without the verification wait.",
  already_submitted: "This number is already with MTN for verification.",
  already_approved: "Good news: this number is already approved.",
  blocked: "Our supplier can't send bundles to this number.",
  try_later: "We couldn't reach MTN's list just now, so nothing was submitted. Please try again in a few minutes.",
  limit_reached: "You've reached today's limit for submitting numbers. Try again tomorrow. You can still buy: MTN verifies the number with your first order.",
};
/** The number is now with MTN (or already was). The other outcomes changed nothing. */
export const submitLanded = (o: SubmitOutcome["outcome"]) => o === "submitted" || o === "submitted_unconfirmed" || o === "already_submitted";
