import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, reload: vi.fn(), agent: { momo_number: "0534961986", momo_name: "Joana Aggrey", momo_network: "mtn" } as { momo_number: string | null; momo_name: string | null; momo_network?: string | null }, payouts: [] as Array<{ status: string }>, error: null as null | { message: string } }));
const thenable = <T,>(value: T): PromiseLike<T> => ({ then: (ok, bad) => Promise.resolve(value).then(ok, bad) });
vi.mock("@/components/agent/AgentShell", () => ({
  p1: () => ({ rpc: (fn: string, args: unknown) => { state.calls.push([fn, args]); return thenable({ data: { changed: true }, error: state.error }); } }),
  useAgent: () => ({ agent: state.agent, payouts: state.payouts, reload: state.reload }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
import PayoutNumber, { payoutDigits, payoutErrorText, payoutFormProblem, payoutNetwork } from "./PayoutNumber";

describe("payout number rules", () => {
  it("reads numbers the ways people type them", () => {
    expect(payoutDigits("020 403 3601")).toBe("0204033601");
    expect(payoutDigits("+233 20 403 3601")).toBe("0204033601");
    expect(payoutDigits("204033601")).toBe("0204033601");
  });
  it("only allows a real number, typed twice the same, with its network and a name", () => {
    expect(payoutFormProblem("02040336", "02040336", "Joana", "telecel")).toMatch(/10-digit/);
    expect(payoutFormProblem("0114033601", "0114033601", "Joana", "telecel")).toMatch(/not on MTN/);
    expect(payoutFormProblem("0204033601", "0204033602", "Joana", "telecel")).toMatch(/not the same/);
    expect(payoutFormProblem("0204033601", "020 403 3601", "Joana Aggrey", null)).toMatch(/network/);
    expect(payoutFormProblem("0204033601", "020 403 3601", "Jo", "telecel")).toMatch(/name/);
    expect(payoutFormProblem("0204033601", "020 403 3601", "Joana Aggrey", "telecel")).toBeNull();
    // A ported number keeps its old prefix, so the network picked may differ from the prefix.
    expect(payoutFormProblem("0244033601", "0244033601", "Joana Aggrey", "telecel")).toBeNull();
  });
  it("reads only the three networks", () => {
    expect(payoutNetwork("telecel")).toBe("telecel");
    expect(payoutNetwork("at")).toBe("at");
    expect(payoutNetwork("vodafone")).toBeNull();
    expect(payoutNetwork(null)).toBeNull();
  });
  it("explains refusals", () => {
    expect(payoutErrorText("too_many_changes")).toMatch(/too many times/);
    expect(payoutErrorText("bad_momo_number")).toMatch(/not right/);
    expect(payoutErrorText("bad_momo_network")).toMatch(/network/);
  });
});

describe("PayoutNumber", () => {
  beforeEach(() => { state.calls.length = 0; state.error = null; state.agent = { momo_number: "0534961986", momo_name: "Joana Aggrey", momo_network: "mtn" }; state.payouts = []; toast.success.mockReset(); toast.error.mockReset(); });

  it("shows where earnings go, and changes it after asking", async () => {
    state.payouts = [{ status: "requested" }];
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PayoutNumber />);
    expect(screen.getByText("0534961986")).toBeTruthy();
    expect(screen.getByText(/MTN MoMo · Joana Aggrey/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.change(screen.getAllByPlaceholderText("0241234567")[0], { target: { value: "0204033601" } });
    const save = screen.getByRole("button", { name: "Save number" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getAllByPlaceholderText("0241234567")[1], { target: { value: "020 403 3601" } });
    expect(save.disabled).toBe(true); // no network picked yet: nothing is chosen for them
    expect(screen.getAllByRole("radio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Telecel" }));
    expect(save.disabled).toBe(false);
    expect(screen.getByText(/waiting withdrawal will be paid to the new number/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save number" })); });
    expect(ask.mock.calls[0][0]).toContain("0204033601 (Telecel MoMo, Joana Aggrey)");
    expect(state.calls).toContainEqual(["agent_set_payout_number", { p_number: "0204033601", p_name: "Joana Aggrey", p_network: "telecel" }]);
    expect(state.reload).toHaveBeenCalled();
  });

  it("opens the form straight away when there is no number yet, and shows a refusal plainly", async () => {
    state.agent = { momo_number: null, momo_name: null, momo_network: null };
    state.error = { message: "too_many_changes" };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PayoutNumber />);
    expect(screen.getByText(/No MoMo number yet/)).toBeTruthy();
    const [a, b] = screen.getAllByPlaceholderText("0241234567");
    fireEvent.change(a, { target: { value: "0244033601" } });
    fireEvent.change(b, { target: { value: "0244033601" } });
    fireEvent.click(screen.getByRole("radio", { name: "MTN" }));
    fireEvent.change(screen.getByPlaceholderText(/As it shows/), { target: { value: "Kofi Mensah" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save number" })); });
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/too many times/));
  });

  it("asks an agent with a saved number but no network to pick one, once", async () => {
    state.agent = { momo_number: "0504984326", momo_name: "Patricia Kyeremaa", momo_network: null };
    render(<PayoutNumber />);
    expect(screen.getByText("Select your MoMo number network")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save network" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Telecel" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save network" })); });
    expect(state.calls).toContainEqual(["agent_set_payout_network", { p_network: "telecel" }]);
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/0504984326 \(Telecel MoMo\)/));
    expect(state.reload).toHaveBeenCalled();
  });

  it("does not ask again once the network is saved", () => {
    state.agent = { momo_number: "0504984326", momo_name: "Patricia Kyeremaa", momo_network: "telecel" };
    render(<PayoutNumber />);
    expect(screen.queryByText("Select your MoMo number network")).toBeNull();
    expect(screen.getByText(/Telecel MoMo · Patricia Kyeremaa/)).toBeTruthy();
  });
});
