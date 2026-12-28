/* Agent withdrawals sent through Paystack Transfers (17 Dec 2026). Pure rules, no Deno or network:
   tested by src/lib/payoutPaystack.test.ts. */

export type PayoutNetwork = "mtn" | "telecel" | "at";
export type TransferState = "pending" | "otp" | "success" | "failed" | "reversed";

/** Paystack's Ghana mobile-money codes (GET /bank?currency=GHS&type=mobile_money). */
export const PAYSTACK_MOMO_BANK: Record<PayoutNetwork, string> = { mtn: "MTN", telecel: "VOD", at: "ATL" };
export const NETWORK_NAME: Record<PayoutNetwork, string> = { mtn: "MTN MoMo", telecel: "Telecel Cash", at: "AirtelTigo Money" };
/** Paystack's price for one transfer to mobile money in Ghana, used when its reply does not say. */
export const PAYOUT_CHARGE = 1;

export const momoBank = (network: string | null | undefined) =>
  network && network in PAYSTACK_MOMO_BANK ? PAYSTACK_MOMO_BANK[network as PayoutNetwork] : null;

export const pesewas = (cedis: number) => Math.round(cedis * 100);
const cedis = (n: number) => `GH₵${(Math.round(n * 100) / 100).toFixed(2)}`;

/** Paystack's transfer status as ours. Anything unknown is "pending": never treated as paid or as safe to send again. */
export function transferState(status: unknown): TransferState {
  const s = String(status ?? "").toLowerCase();
  if (s === "success") return "success";
  if (s === "reversed") return "reversed";
  if (["failed", "abandoned", "blocked", "rejected"].includes(s)) return "failed";
  if (s === "otp") return "otp";
  return "pending";
}

/** Paystack's charge for a transfer, in cedis, when its reply carries one. */
export function feeFrom(data: Record<string, unknown> | null | undefined): number | null {
  const v = Number(data?.fee_charged);
  return Number.isFinite(v) && v >= 0 && data?.fee_charged != null ? Math.round(v) / 100 : null;
}

const words = (name: string | null | undefined) => String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, " ")
  .split(/\s+/).filter((w) => w.length >= 3);

/** Does the name Paystack gives for the number share a real word with the name the agent typed?
 *  null when the agent gave no name (nothing to compare). Names come in any order and case: "KWAME A MENSAH" = "Mensah Kwame". */
export function namesMatch(resolved: string | null | undefined, given: string | null | undefined): boolean | null {
  const g = words(given);
  if (!g.length) return null;
  const r = new Set(words(resolved));
  return g.some((w) => r.has(w));
}

/** Why auto-pay leaves a withdrawal for the owner, or null when it may be sent. In this order, so the reason shown is
 *  the first thing to fix. */
export function autoHoldReason(x: {
  network: string | null | undefined; net: number; maxAuto: number;
  resolvedName: string | null; givenName: string | null; balance: number | null; charge?: number;
}): string | null {
  if (!momoBank(x.network)) return "No MoMo network chosen.";
  if (!(x.net > 0)) return "Nothing to send.";
  if (x.net > x.maxAuto) return `Above the auto-pay limit of ${cedis(x.maxAuto)}.`;
  // A payout number changed in the last 24 hours no longer holds auto-pay (owner, 28 Dec 2026). The owner still gets
  // the "Payout number changed" alert when it changes, and the name check below still applies.
  if (!x.resolvedName) return "Paystack could not find this MoMo number on that network.";
  const match = namesMatch(x.resolvedName, x.givenName);
  if (match === null) return `No name on the withdrawal to compare with ${x.resolvedName}.`;
  if (!match) return `Name on the MoMo is ${x.resolvedName}, the agent gave ${x.givenName}.`;
  if (x.balance == null) return "Could not read the Paystack balance.";
  if (x.balance < x.net + (x.charge ?? PAYOUT_CHARGE)) return `Paystack balance is ${cedis(x.balance)}. Top up to pay it.`;
  return null;
}

/** The words Paystack gives for a failed transfer, if any. */
export function failureText(data: Record<string, unknown> | null | undefined): string | null {
  const f = data?.failures as unknown;
  const first = Array.isArray(f) ? f[0] : f;
  const fromFailures = first && typeof first === "object" ? (first as Record<string, unknown>).message ?? (first as Record<string, unknown>).reason : first;
  const text = [fromFailures, data?.gateway_response, data?.complete_message].find((v) => typeof v === "string" && v.trim());
  return text ? String(text).trim().slice(0, 200) : null;
}

/** A Ghana MoMo number as 0XXXXXXXXX, from 0…, 233…, +233… or 9 digits; null when it isn't one. */
export function normalMomo(text: unknown): string | null {
  const d = String(text ?? "").replace(/\D/g, "");
  const local = d.startsWith("233") && d.length === 12 ? `0${d.slice(3)}` : d.length === 9 ? `0${d}` : d;
  return /^0[2-5]\d{8}$/.test(local) ? local : null;
}

export const SEND_PURPOSES = ["supplier_topup", "expense", "to_bank", "to_bank2", "owner_withdrawal"] as const;
export type SendPurpose = (typeof SEND_PURPOSES)[number];

/** Why a "Send money" request can't go, or null. Amount in cedis, at most 2 decimals. */
export function sendProblem(x: { number: string | null; network: unknown; amount: unknown; purpose: unknown; supplier: unknown; note: unknown }): string | null {
  if (!x.number) return "Type a 10-digit MoMo number.";
  if (!momoBank(String(x.network ?? ""))) return "Choose the network of the MoMo number.";
  const a = Number(x.amount);
  if (!Number.isFinite(a) || a <= 0 || Math.round(a * 100) !== Math.round(a * 100 * 1000) / 1000) return "Type the amount, like 50 or 50.50.";
  if (!SEND_PURPOSES.includes(String(x.purpose) as SendPurpose)) return "Choose what the money is for.";
  if (x.purpose === "supplier_topup" && !String(x.supplier ?? "").trim()) return "Choose the supplier.";
  if ((x.purpose === "expense" || x.purpose === "owner_withdrawal") && String(x.note ?? "").trim().length < 3) return "Add a short note saying what it was for.";
  return null;
}
