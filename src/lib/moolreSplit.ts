/* Moolre's switch on Finance → Payment gateway (20 Dec 2026, owner: "5gb above goes to moolre and below to paystack ...
   split by money"; "I should turn it on, turn it off anytime I want"). site_settings 'moolre' {mode, split_from}:
   off · split (payments of split_from or more go to Moolre, smaller ones to the usual gateway) · everyone (Moolre takes
   every payment first) · admins / master (old testing modes, shown but not offered). The amount compared is what the
   customer pays: our price + 4%. On Moolre the customer still pays only that (moolreAsk). */

export type MoolreMode = "off" | "split" | "everyone" | "admins" | "master";
export const MOOLRE_CHOICES: { mode: MoolreMode; label: string }[] = [
  { mode: "off", label: "Off" },
  { mode: "split", label: "Split" },
  { mode: "everyone", label: "All Moolre" },
];

const cedis = (n: number) => `GH₵${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** The small badge beside "Moolre". */
export function moolreBadge(mode: MoolreMode, from: number): string {
  if (mode === "everyone") return "On";
  if (mode === "split") return `Split · ${cedis(from)}+`;
  if (mode === "off") return "Off";
  return "Testing";
}

/** One line saying who takes what right now. */
export function moolreLine(mode: MoolreMode, from: number, gateway: string): string {
  if (mode === "everyone") return `Moolre takes every payment first: data (our site, guests and agents' stores), wallet top-ups, agent plans, checkers and AFA, sub-agent fees and domains. If Moolre cannot open its page, ${gateway} takes the payment.`;
  if (mode === "split") return `Payments of ${cedis(from)} and above go through Moolre, smaller ones through ${gateway}. Covers data (our site, guests and agents' stores), wallet top-ups, agent plans, checkers and AFA, sub-agent fees and domains. Customers pay the same on both.`;
  if (mode === "off") return `Off. ${gateway} takes every payment.`;
  return `Testing: only ${mode === "master" ? "the master account" : "admin accounts"} pay through Moolre; everyone else uses ${gateway}.`;
}

/** The question asked before a change. */
export function moolreConfirmText(mode: MoolreMode, from: number, gateway: string): string {
  if (mode === "everyone") return "Send every new payment through Moolre first?";
  if (mode === "split") return `Send payments of ${cedis(from)} and above through Moolre, and smaller ones through ${gateway}?`;
  return `Stop Moolre? Every new payment goes through ${gateway}. Payments already started on Moolre still finish.`;
}

/** What a change says once saved. */
export function moolreSavedText(mode: MoolreMode, from: number, gateway: string): string {
  if (mode === "everyone") return "Moolre takes every payment first.";
  if (mode === "split") return `Split on: ${cedis(from)} and above to Moolre, smaller to ${gateway}.`;
  return "Moolre switched off.";
}

/** The amount typed for Split: a number from 1 to 10,000, two decimals at most. Null when it is fine. */
export function splitFromProblem(raw: string): string | null {
  const t = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return "Enter an amount in cedis, like 20.";
  const n = Number(t);
  if (n < 1 || n > 10000) return "Use an amount from GH₵1 to GH₵10,000.";
  return null;
}

/** The header badge on the Payment gateway card. */
export function gatewayBadge(mode: MoolreMode, gateway: string): string {
  return mode === "everyone" ? "Moolre" : mode === "split" ? `${gateway} + Moolre` : gateway;
}
