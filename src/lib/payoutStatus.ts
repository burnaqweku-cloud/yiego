/** A withdrawal's status. An agent can cancel their own only while it is "requested" (shown as "waiting"). */
export type PayoutStatus = "requested" | "approved" | "paid" | "rejected" | "cancelled";

/** What the agent sees on their own list. */
export function agentPayoutLabel(status: string): string {
  return status === "requested" ? "waiting" : status === "approved" ? "being sent" : status;
}

/** What the admin sees on the payments list. */
export function adminPayoutLabel(status: string): string {
  return status === "requested" ? "waiting" : status === "cancelled" ? "cancelled by agent" : status;
}

export const canCancelPayout = (status: string) => status === "requested";

/** Plain words for a refused cancel (phase1.agent_cancel_payout). */
export function cancelPayoutError(message: string): string {
  if (message.includes("cannot_cancel:approved")) return "Too late to cancel: we're already sending this one.";
  if (message.includes("cannot_cancel:paid")) return "This one has already been paid.";
  if (message.includes("cannot_cancel")) return "This withdrawal can no longer be cancelled.";
  return "Could not cancel. Please try again.";
}

/** The admin's Paid / Reject on a withdrawal the agent cancelled: the server's own sentence, or null for any other error. */
export function agentCancelledNotice(message: string): string | null {
  const at = message.indexOf("agent_cancelled:");
  return at < 0 ? null : message.slice(at + "agent_cancelled:".length).trim() || "The agent cancelled this withdrawal. Do not send it.";
}
