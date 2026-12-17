/* Agent withdrawals paid through Paystack Transfers (17 Dec 2026): what the admin Payments page says about each one.
   The server decides everything (edge function agent-payout-paystack, phase1.agent_payout_paystack_*); these only word it. */

export type PsState = "held" | "sending" | "pending" | "otp" | "success" | "failed" | "reversed";
export type PsTone = "info" | "warn" | "bad";
export interface PsLine { tone: PsTone; text: string; action: "check" | "retry" | null }

/** Paystack has it and has not finished: no Mark paid, Reject or second send meanwhile. */
export const psBusy = (state: string | null | undefined) => state === "sending" || state === "pending" || state === "otp";

export function psLine(state: string | null | undefined, message?: string | null): PsLine | null {
  const why = message?.trim() ? message.trim().replace(/\.$/, "") : "";
  switch (state) {
    case "sending":
    case "pending":
      return { tone: "info", text: "Paystack is sending it. It shows Paid when Paystack confirms.", action: "check" };
    case "otp":
      return { tone: "warn", text: "Paystack is waiting for an OTP. Turn off \"Confirm transfers before sending\" in Paystack, then tap Check now.", action: "check" };
    case "held":
      return { tone: "warn", text: `Auto-pay left this one for you${why ? `: ${why}` : ""}.`, action: null };
    case "failed":
      return { tone: "bad", text: `Paystack couldn't pay it${why ? `: ${why}` : ""}.`, action: "retry" };
    case "reversed":
      return { tone: "bad", text: `Paystack sent it back${why ? `: ${why}` : ""}. The money is back in the Paystack balance.`, action: "retry" };
    default:
      return null;
  }
}

/** What the admin is told after tapping Send. */
export function sendResultText(r: { ok?: boolean; state?: string; error?: string; note?: string } | null | undefined): { good: boolean; text: string } {
  if (!r) return { good: false, text: "No answer. Check the list before trying again." };
  if (r.error) return { good: false, text: r.error };
  switch (r.state) {
    case "success": return { good: true, text: "Paid. The agent has been emailed." };
    case "pending":
    case "sending": return { good: true, text: r.note ?? "Sent to Paystack. It shows Paid when Paystack confirms." };
    case "otp": return { good: false, text: "Paystack is waiting for an OTP. Turn off \"Confirm transfers before sending\" in Paystack." };
    case "failed": return { good: false, text: "Paystack couldn't pay it. Nothing was sent." };
    default: return { good: Boolean(r.ok), text: r.note ?? "Done." };
  }
}

export const TOPUP_FROM = [
  { value: "bank", label: "Bank" },
  { value: "bank2", label: "Bank 2" },
  { value: "outside_funding", label: "My own money" },
] as const;
export type TopupFrom = (typeof TOPUP_FROM)[number]["value"];

/** The amount typed for a top-up, or why it can't be recorded. */
export function topupAmount(text: string): { amount: number | null; problem: string | null } {
  const t = text.trim().replace(/,/g, "");
  if (!t) return { amount: null, problem: "Enter the amount you topped up." };
  if (!/^\d+(\.\d+)?$/.test(t)) return { amount: null, problem: "Enter the amount as a number, like 400." };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { amount: null, problem: "Use at most 2 decimal places." };
  const n = Number(t);
  if (n <= 0) return { amount: null, problem: "Enter the amount as a number, like 400." };
  return { amount: n, problem: null };
}
