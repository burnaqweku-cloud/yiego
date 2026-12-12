import { beforeEach, describe, expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
import { checkNumbers, checkNumbersFull, submitNumbers, submitLanded } from "./mtnCheck";
describe("supplier-specific MTN checker", () => {
  beforeEach(() => invoke.mockReset());
  it("requests v2 and disables submit for DataSika", async () => {
    invoke.mockResolvedValue({ data: { submit: false, results: [{ msisdn: "0540000000", status: "checking" }] }, error: null });
    const r = await checkNumbersFull(["0540000000"]);
    expect(r.canSubmit).toBe(false);
    expect(r.results[0].status).toBe("checking");
    expect(invoke).toHaveBeenCalledWith("check-mtn-number", { body: { action: "check", numbers: ["0540000000"], v: 2 } });
  });
  it("keeps DBH submit enabled including older responses without the flag", async () => {
    invoke.mockResolvedValue({ data: { results: [] }, error: null });
    expect((await checkNumbersFull([])).canSubmit).toBe(true);
  });
  it("preserves the results-only checker contract", async () => {
    const results = [{ msisdn: "0540000000", status: "checking" }];
    invoke.mockResolvedValue({ data: { results, submit: false }, error: null });
    expect(await checkNumbers(["0540000000"])).toEqual(results);
  });
  it("requests v2 on submit and never records checking/verify-on-order as submitted", async () => {
    invoke.mockResolvedValue({ data: { outcomes: [] }, error: null });
    await submitNumbers(["0540000000"], "checker");
    expect(invoke).toHaveBeenCalledWith("check-mtn-number", { body: expect.objectContaining({ action: "submit", v: 2 }) });
    expect(submitLanded("checking")).toBe(false);
    expect(submitLanded("verify_on_order")).toBe(false);
  });
});