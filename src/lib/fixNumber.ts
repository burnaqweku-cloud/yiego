/* Fixing a wrong number on a paid order (18 Dec 2026, owner).
   The database decides (phase1.order_fix_recipient): only the account that placed the order, or a guest with the
   checkout email, can change the number, only while the order is held as "wrong network" with nothing sent (or the
   supplier's attempt refunded), and only to a number on the order's network. These helpers decide what a screen shows.

   Who may see the box in the agent dashboard: only on the agent's OWN buy (the order's account is the agent's own).
   A store customer's order is never fixable by the agent (owner: "Agents can just change number to any number they
   wish ... and the customer who bought from the store will suffer for it"); the customer fixes it on the store's
   Track page. */

export interface FixableOrder { status: string; admin_resolution_status: string | null; user_id?: string | null }

/** The order is held because the number is not on the network bought. */
export const isWrongNumber = (o: Pick<FixableOrder, "status" | "admin_resolution_status">) =>
  o.status === "failed_needs_review" && o.admin_resolution_status === "wrong_network";

/** In the agent dashboard: "own" = the agent's own buy (box shown), "customer" = a store customer's (no box), null = not held. */
export function agentFixKind(o: FixableOrder, myUserId: string | null | undefined): "own" | "customer" | null {
  if (!isWrongNumber(o)) return null;
  return myUserId && o.user_id && o.user_id === myUserId ? "own" : "customer";
}

/** The number as typed: digits only, 233… turned into 0…, at most 10 digits. */
export function cleanNumber(v: string): string {
  let d = v.replace(/\D/g, "");
  if (d.startsWith("233")) d = `0${d.slice(3)}`;
  return d.slice(0, 10);
}

export const numberReady = (v: string) => /^0\d{9}$/.test(v);

const ERRORS: Record<string, string> = {
  not_allowed: "We couldn't confirm this order is yours. Sign in with the account you ordered with, or use the email you paid with.",
  still_wrong_network: "That number isn't on the right network either. Check the first three digits.",
  invalid_phone: "Enter a valid 10-digit number starting with 0.",
  same_number: "That's the same number. Enter the correct one.",
  number_has_open_order: "That number already has an order in progress. Wait for it to finish first.",
  too_many_attempts: "Too many tries today. Please contact support with the Order ID.",
  not_fixable: "This order can no longer be changed here.",
};

/** Plain words for a refusal from order_fix_recipient. */
export function fixErrorText(message: string | null | undefined): string {
  const m = message ?? "";
  const key = Object.keys(ERRORS).find((k) => m.includes(k));
  return key ? ERRORS[key] : "Couldn't update the number. Please try again.";
}
