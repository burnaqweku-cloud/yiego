import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useSearchParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* The drill-down list is the other half of the Orders filter: the address carries the dates,
   so a picked day must land on both ends and a picked range must stay a range. */
const thenable = <T,>(value: T): PromiseLike<T> => ({ then: (ok, bad) => Promise.resolve(value).then(ok, bad) });
const queries = vi.hoisted(() => [] as [string, string, string][][]);

vi.mock("@/lib/admin-data", () => ({
  formatAdminDate: (v: string) => v,
  adminDatabase: () => ({
    from: (table: string) => {
      const log: [string, string, string][] = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: string) => { log.push([table, "eq", `${k}=${v}`]); return q; },
        gte: (k: string, v: string) => { log.push([table, "gte", `${k}=${v}`]); return q; },
        lte: (k: string, v: string) => { log.push([table, "lte", `${k}=${v}`]); return q; },
        not: () => q,
        order: () => q,
        range: () => { queries.push(log.slice()); return thenable({ data: [] }); },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [] }).then(ok),
      };
      return q;
    },
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: () => thenable({ data: null, error: null }) } } }));
vi.mock("@/components/admin/SupplierBadge", () => ({ default: () => null, useFallbackOrigins: () => [] }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AdminOrdersReceived from "./AdminOrdersReceived";

const Address = () => { const [p] = useSearchParams(); return <div data-testid="address">{p.toString()}</div>; };
const renderList = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><AdminOrdersReceived /><Address /></MemoryRouter>);
const address = () => screen.getByTestId("address").textContent ?? "";
const paidAt = () => {
  const last = queries[queries.length - 1] ?? [];
  return { from: last.find(([, m, k]) => m === "gte" && k.startsWith("paid_at"))?.[2].split("=")[1], to: last.find(([, m, k]) => m === "lte" && k.startsWith("paid_at"))?.[2].split("=")[1] };
};

describe("the Orders list day filter", () => {
  beforeEach(() => { queries.length = 0; });

  it("keeps a picked range as a range", async () => {
    renderList("/admin/orders/received?bucket=all&from=2026-11-20&to=2026-11-26");
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    expect(screen.getByLabelText("From date")).toHaveValue("2026-11-20");
    expect(screen.getByLabelText("To date")).toHaveValue("2026-11-26");
    expect(screen.getByRole("tab", { name: "Date range" })).toHaveAttribute("aria-selected", "true");
    expect(paidAt()).toEqual({ from: "2026-11-20T00:00:00.000Z", to: "2026-11-26T23:59:59.999Z" });
  });

  it("narrowing a range to one day writes both ends and asks for that day alone", async () => {
    renderList("/admin/orders/received?bucket=all&from=2026-11-20&to=2026-11-26");
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("tab", { name: "One day" }));
    await waitFor(() => expect(address()).toContain("from=2026-11-20"));
    expect(address()).toContain("to=2026-11-20");
    expect(address()).toContain("mode=day");
    expect(screen.getByLabelText("Day · Ghana time")).toHaveValue("2026-11-20");
    expect(screen.queryByLabelText("To date")).not.toBeInTheDocument();
    await waitFor(() => expect(paidAt().from).toBe("2026-11-20T00:00:00.000Z"));
    expect(paidAt().to).toBe("2026-11-20T23:59:59.999Z");
  });

  it("picking a different day moves both ends", async () => {
    renderList("/admin/orders/received?bucket=all&from=2026-11-20&to=2026-11-20&mode=day");
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    fireEvent.change(screen.getByLabelText("Day · Ghana time"), { target: { value: "2026-11-28" } });
    await waitFor(() => expect(address()).toContain("to=2026-11-28"));
    expect(address()).toContain("from=2026-11-28");
    await waitFor(() => expect(paidAt().from).toBe("2026-11-28T00:00:00.000Z"));
    expect(paidAt().to).toBe("2026-11-28T23:59:59.999Z");
  });

  it("going back to a range keeps the dates and does not snap back to one day", async () => {
    renderList("/admin/orders/received?bucket=all&from=2026-11-20&to=2026-11-20&mode=day");
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("tab", { name: "Date range" }));
    await waitFor(() => expect(address()).toContain("mode=range"));
    expect(screen.getByLabelText("From date")).toHaveValue("2026-11-20");
    expect(screen.getByLabelText("To date")).toHaveValue("2026-11-20");
  });
});
