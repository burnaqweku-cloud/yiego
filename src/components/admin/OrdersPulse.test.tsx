import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* The Orders card is where the owner filters days. These checks run the real component with the
   database stood in, and read back the dates it actually asks the database for. */
const thenable = <T,>(value: T): PromiseLike<T> => ({ then: (ok, bad) => Promise.resolve(value).then(ok, bad) });
const calls = vi.hoisted(() => ({ pulse: [] as Record<string, unknown>[] }));

vi.mock("@/lib/admin-data", () => ({
  adminDatabase: () => ({
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "admin_orders_pulse") calls.pulse.push(args);
      if (fn === "admin_orders_profit") return thenable({ data: null });
      return thenable({ data: { orders: 12, delivered: 9, refunded: 1, cancelled: 0, revenue: 100, gb: 20, agent_margin: 5, agent_orders: 3, by_network: [], by_day: [], by_hour: Array(24).fill(0) } });
    },
  }),
}));

import OrdersPulse from "./OrdersPulse";

const renderPulse = () => render(<MemoryRouter><OrdersPulse /></MemoryRouter>);
const lastPulse = () => calls.pulse[calls.pulse.length - 1];

describe("the Orders day filter", () => {
  beforeEach(() => { calls.pulse.length = 0; });

  it("keeps the start/end filter and offers a day on its own", async () => {
    renderPulse();
    await waitFor(() => expect(calls.pulse.length).toBeGreaterThan(0));
    expect(screen.getByRole("tab", { name: "Pick a day" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Pick dates" })).toBeInTheDocument();
    // Today is one day, so no boxes are shown until the admin asks to pick something.
    expect(screen.queryByLabelText("From date")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Day · Ghana time")).not.toBeInTheDocument();
  });

  it("asks for one day alone when a day is picked", async () => {
    renderPulse();
    await waitFor(() => expect(calls.pulse.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("tab", { name: "Pick a day" }));
    fireEvent.change(await screen.findByLabelText("Day · Ghana time"), { target: { value: "2026-11-28" } });
    await waitFor(() => {
      expect(lastPulse().p_from).toBe("2026-11-28T00:00:00.000Z");
      expect(lastPulse().p_to).toBe("2026-11-28T23:59:59.999Z");
    });
  });

  it("still asks for a run of days when dates are picked", async () => {
    renderPulse();
    await waitFor(() => expect(calls.pulse.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("tab", { name: "Pick dates" }));
    fireEvent.change(await screen.findByLabelText("From date"), { target: { value: "2026-11-20" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-26" } });
    await waitFor(() => {
      expect(lastPulse().p_from).toBe("2026-11-20T00:00:00.000Z");
      expect(lastPulse().p_to).toBe("2026-11-26T23:59:59.999Z");
    });
  });
});
