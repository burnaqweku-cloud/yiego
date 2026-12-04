import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import DayFilter from "./DayFilter";

/* The control behind "pick a day" and "pick dates": both ways hand the screen the same
   { from, to } pair, so nothing behind it has to know which one was chosen. */
describe("the day filter control", () => {
  it("shows one box for one day and hands back that date on both ends", () => {
    const onChange = vi.fn();
    render(<DayFilter mode="day" from="2026-12-04" to="2026-12-04" onChange={onChange} />);
    expect(screen.queryByLabelText("From date")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("To date")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Day · Ghana time"), { target: { value: "2026-11-28" } });
    expect(onChange).toHaveBeenCalledWith({ from: "2026-11-28", to: "2026-11-28" });
  });

  it("keeps the other end when a range is moved", () => {
    const onChange = vi.fn();
    render(<DayFilter mode="range" from="2026-12-01" to="2026-12-04" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-12-09" } });
    expect(onChange).toHaveBeenCalledWith({ from: "2026-12-01", to: "2026-12-09" });
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-12-02" } });
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-12-02", to: "2026-12-04" });
  });

  it("only offers the one-day / range switch when the screen asks for it", () => {
    const { rerender } = render(<DayFilter mode="range" from="2026-12-01" to="2026-12-04" onChange={() => {}} />);
    expect(screen.queryByRole("tab", { name: "One day" })).not.toBeInTheDocument();
    rerender(<DayFilter mode="range" from="2026-12-01" to="2026-12-04" onChange={() => {}} onMode={() => {}} />);
    expect(screen.getByRole("tab", { name: "One day" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Date range" })).toBeInTheDocument();
  });
});
