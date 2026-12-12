import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
const { checkNumbersFull } = vi.hoisted(() => ({ checkNumbersFull: vi.fn() }));
vi.mock("@/lib/mtnCheck", () => ({ checkNumbersFull }));
import MtnCheckInfoSheet from "./MtnCheckInfoSheet";
describe("supplier-specific MTN help", () => {
  it("keeps DBH submit guidance when the checker permits submit", async () => {
    checkNumbersFull.mockResolvedValue({ results: [], canSubmit: true });
    render(<MemoryRouter><MtnCheckInfoSheet open onClose={() => {}} /></MemoryRouter>);
    await screen.findByText("Submit this number for MTN verification");
  });
  it("never instructs a DataSika buyer to submit a number", async () => {
    checkNumbersFull.mockResolvedValue({ results: [], canSubmit: false });
    render(<MemoryRouter><MtnCheckInfoSheet open onClose={() => {}} /></MemoryRouter>);
    await waitFor(() => expect(checkNumbersFull).toHaveBeenCalledWith([]));
    expect(screen.queryByText("Submit this number for MTN verification")).toBeNull();
  });
});