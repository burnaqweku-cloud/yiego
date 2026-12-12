import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { checkNumbersFull, submitNumbers } = vi.hoisted(() => ({ checkNumbersFull: vi.fn(), submitNumbers: vi.fn() }));
vi.mock("@/lib/mtnCheck", async (original) => ({ ...(await original<typeof import("@/lib/mtnCheck")>()), checkNumbersFull, submitNumbers }));
import CheckMtn from "./CheckMtn";
import { STATUS_COPY } from "@/lib/mtnCheck";
describe("MTN checker submit visibility", () => {
  beforeEach(() => { checkNumbersFull.mockReset(); submitNumbers.mockReset(); });
  it("hides single and bulk submit for DataSika and shows our waiting copy", async () => {
    checkNumbersFull.mockResolvedValue({ canSubmit: false, results: [{ msisdn: "0540000000", status: "checking", message: "DataSika refuses this order", submitted: null }] });
    render(<MemoryRouter><CheckMtn embedded /></MemoryRouter>);
    fireEvent.change(screen.getByRole("textbox", { name: "MTN number to check" }), { target: { value: "0540000000" } });
    await screen.findByText("Being checked");
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
    expect(screen.getByText(STATUS_COPY.checking.text)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/0241234567/), { target: { value: "0540000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Check 1 number" }));
    await waitFor(() => expect(screen.getAllByText("Being checked")).toHaveLength(2));
    expect(screen.queryByText("DataSika refuses this order")).toBeNull();
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
    expect(submitNumbers).not.toHaveBeenCalled();
  });
  it("keeps single and bulk submit available for DBH", async () => {
    checkNumbersFull.mockResolvedValue({ canSubmit: true, results: [{ msisdn: "0540000000", status: "not_approved", message: null, submitted: null }] });
    render(<MemoryRouter><CheckMtn embedded /></MemoryRouter>);
    fireEvent.change(screen.getByRole("textbox", { name: "MTN number to check" }), { target: { value: "0540000000" } });
    await screen.findByRole("button", { name: "Submit this number for MTN verification →" });
    fireEvent.change(screen.getByPlaceholderText(/0241234567/), { target: { value: "0540000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Check 1 number" }));
    await screen.findByRole("button", { name: "Submit 1 for verification" });
  });
  it("does not offer submit for a not-approved DataSika number", async () => {
    checkNumbersFull.mockResolvedValue({ canSubmit: false, results: [{ msisdn: "0540000000", status: "not_approved", message: "Supplier refusal", submitted: null }] });
    render(<MemoryRouter><CheckMtn embedded /></MemoryRouter>);
    fireEvent.change(screen.getByRole("textbox", { name: "MTN number to check" }), { target: { value: "0540000000" } });
    await screen.findByText(STATUS_COPY.not_approved.text);
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
    expect(screen.queryByText("Supplier refusal")).toBeNull();
  });
});