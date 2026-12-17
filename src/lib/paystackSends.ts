/* "Send money" from the Paystack balance (17 Dec 2026, owner: "Let's say I want to send someone money, I can just create it
   from my admin panel"). What each send is for decides how Finance books it; the server decides everything else. */

export type SendPurpose = "supplier_topup" | "expense" | "to_bank" | "to_bank2" | "owner_withdrawal";
export type SendNetwork = "mtn" | "telecel" | "at";

export const SEND_PURPOSES: { value: SendPurpose; label: string; books: string }[] = [
  { value: "supplier_topup", label: "Supplier top-up", books: "Counted as money at that supplier." },
  { value: "expense", label: "Business expense", books: "Counted as a business cost." },
  { value: "to_bank", label: "Move to Bank", books: "Moves to Money at bank. Profit doesn't change." },
  { value: "to_bank2", label: "Move to Bank 2", books: "Moves to Money at bank 2. Profit doesn't change." },
  { value: "owner_withdrawal", label: "Take out for myself", books: "Taken off capital, like \"Take money out\"." },
];
export const purposeLabel = (p: string | null | undefined) => SEND_PURPOSES.find((x) => x.value === p)?.label ?? "Other";

export const SEND_NETWORKS: { value: SendNetwork; label: string }[] = [
  { value: "mtn", label: "MTN" },
  { value: "telecel", label: "Telecel" },
  { value: "at", label: "AirtelTigo" },
];

/** A MoMo number as 0XXXXXXXXX, from 0…, 233… or +233…, or null. */
export function momoNumber(text: string): string | null {
  const d = text.replace(/\D/g, "");
  const local = d.startsWith("233") && d.length === 12 ? `0${d.slice(3)}` : d.length === 9 ? `0${d}` : d;
  return /^0[2-5]\d{8}$/.test(local) ? local : null;
}

export interface SendForm { number: string; network: SendNetwork | null; amount: string; purpose: SendPurpose | null; supplier: string | null; note: string }

/** The first thing to fix on the form, or null when it can be checked with Paystack. */
export function sendFormProblem(f: SendForm, balance: number | null): string | null {
  if (!momoNumber(f.number)) return "Type a 10-digit MoMo number, like 0241234567.";
  if (!f.network) return "Choose the network of the MoMo number.";
  const t = f.amount.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t) || Number(t) <= 0) return "Type the amount, like 50 or 50.50.";
  if (!f.purpose) return "Choose what the money is for.";
  if (f.purpose === "supplier_topup" && !f.supplier) return "Choose the supplier.";
  if ((f.purpose === "expense" || f.purpose === "owner_withdrawal") && f.note.trim().length < 3) return "Add a short note saying what it was for.";
  if (balance != null && Number(t) + 1 > balance) return `The Paystack balance is GH₵${balance.toFixed(2)}. Top up first.`;
  return null;
}

export type SendState = "sending" | "pending" | "success" | "failed" | "reversed";
export const SEND_STATE: Record<SendState, { label: string; tone: "good" | "warn" | "bad" | "muted" }> = {
  sending: { label: "Sending", tone: "warn" },
  pending: { label: "Sending", tone: "warn" },
  success: { label: "Paid", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  reversed: { label: "Came back", tone: "bad" },
};
