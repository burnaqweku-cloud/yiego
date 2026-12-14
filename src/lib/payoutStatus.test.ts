import { describe, expect, it } from "vitest";
import { adminPayoutLabel, agentCancelledNotice, agentPayoutLabel, canCancelPayout, cancelPayoutError } from "./payoutStatus";

describe("withdrawal cancel rules", () => {
  it("lets an agent cancel only while the withdrawal is waiting", () => {
    expect(canCancelPayout("requested")).toBe(true);
    for (const s of ["approved", "paid", "rejected", "cancelled"]) expect(canCancelPayout(s)).toBe(false);
  });
  it("names each status for the agent and the admin", () => {
    expect(agentPayoutLabel("requested")).toBe("waiting");
    expect(agentPayoutLabel("approved")).toBe("being sent");
    expect(agentPayoutLabel("cancelled")).toBe("cancelled");
    expect(adminPayoutLabel("cancelled")).toBe("cancelled by agent");
    expect(adminPayoutLabel("requested")).toBe("waiting");
  });
  it("explains a refused cancel", () => {
    expect(cancelPayoutError("cannot_cancel:approved")).toBe("Too late to cancel: we're already sending this one.");
    expect(cancelPayoutError("cannot_cancel:paid")).toBe("This one has already been paid.");
    expect(cancelPayoutError("cannot_cancel:rejected")).toBe("This withdrawal can no longer be cancelled.");
    expect(cancelPayoutError("cannot_cancel:cancelled")).toBe("This withdrawal can no longer be cancelled.");
    expect(cancelPayoutError("payout_not_found")).toBe("Could not cancel. Please try again.");
  });
  it("shows the admin the server's sentence when the agent cancelled", () => {
    expect(agentCancelledNotice("agent_cancelled: The agent cancelled this withdrawal at 14:05 on 14 Dec (Ghana time) and the money is back in their earnings. Do not send it."))
      .toBe("The agent cancelled this withdrawal at 14:05 on 14 Dec (Ghana time) and the money is back in their earnings. Do not send it.");
    expect(agentCancelledNotice("master_admin_required")).toBeNull();
  });
});
