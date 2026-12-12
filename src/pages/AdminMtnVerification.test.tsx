import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueOrder, SendResult } from "@/lib/mtn-verification-admin";

const orders: QueueOrder[] = Array.from({ length: 25 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, order_reference: `YG-T${String(i).padStart(9, "0")}`, phone: `05400000${String(i).padStart(2, "0")}`,
  bundle: "1GB", amount: 4.1, store_name: null, paid_at: "2026-10-20T10:00:00Z", held_since: "2026-10-20T10:00:00Z", days_waiting: 28,
  check_status: "approved", check_message: null, checked_at: "2026-11-17T09:26:00Z", supplier_purchase_id: null, send: null, dbh_cost: 3.95,
  supplier: "databundleshub", ds_status: null, ds_can_order_now: null, ds_check_state: null, ds_message: null, ds_checked_at: null,
}));
const dsOrder: QueueOrder = { ...orders[0], id: "ds-held", order_reference: "YG-DSHELD", supplier: "datasika", ds_status: "not_eligible", ds_check_state: "still_checking", ds_can_order_now: false, ds_message: "Checking with MTN" };
const dsRun = { status: "success", held_orders: 1, asked: 1, skipped_recent: 0, left_for_next_run: 0, ready: 1, released_orders: 1, still_checking: 0, not_eligible: 0, unable_to_verify: 0, not_enforced: 0, errors: 0, error_kinds: {}, retry_after_sec: null };
const dataSikaSweep = vi.fn(async () => dsRun);
const dataSikaCheck = vi.fn(async (_phones: string[]) => ({ ...dsRun, results: [{ phone: "054•••000", status: "eligible", can_order_now: true, check_state: "finished", released: 1 }] }));
const sendOrders = vi.fn<(ids: string[]) => Promise<{ ok: boolean; results: SendResult[] }>>();
vi.mock("@/lib/mtn-verification-admin", async (original) => ({
  ...(await original<typeof import("@/lib/mtn-verification-admin")>()),
  loadQueue: vi.fn(async () => [...orders, dsOrder]),
  loadChecks: vi.fn(async () => []),
  loadDbhWallet: vi.fn(async () => ({ balance: 5000, checked_at: "2026-11-17T10:00:00Z" })),
  sendOrders: (ids: string[]) => sendOrders(ids),
  dataSikaSweep: () => dataSikaSweep(),
  dataSikaCheck: (phones: string[]) => dataSikaCheck(phones),
}));
import AdminMtnVerification from "./AdminMtnVerification";

const sent = (ids: string[]) => ({ ok: true, results: ids.map((id) => ({ orderId: id, reference: id, outcome: "sent" as const, detail: "Sent to DBH" })) });

async function sendAll() {
  render(<MemoryRouter><AdminMtnVerification /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("button", { name: "All" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "All" }));
  fireEvent.click(screen.getByRole("button", { name: /Send 25 orders/ }));
}

describe("MTN verification send", () => {
  beforeEach(() => { sendOrders.mockReset(); dataSikaSweep.mockClear(); dataSikaCheck.mockClear(); vi.spyOn(window, "confirm").mockReturnValue(true); });

  it("never selects or sends a DataSika order even if DBH's old check says approved", async () => {
    sendOrders.mockImplementation(async (ids) => sent(ids));
    await sendAll();
    await waitFor(() => expect(sendOrders).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("checkbox", { name: "Select YG-DSHELD" })).toBeNull();
    expect(sendOrders.mock.calls.flatMap((c) => c[0])).not.toContain("ds-held");
  });

  it("checks one DataSika number through its own action", async () => {
    render(<MemoryRouter><AdminMtnVerification /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Check YG-DSHELD" }));
    await waitFor(() => expect(dataSikaCheck).toHaveBeenCalledWith([dsOrder.phone]));
    expect(sendOrders).not.toHaveBeenCalled();
  });

  it("sweeps DataSika without using the DBH sender", async () => {
    render(<MemoryRouter><AdminMtnVerification /></MemoryRouter>);
    await screen.findByRole("button", { name: "Check YG-DSHELD" });
    fireEvent.click(screen.getByRole("button", { name: "Check all with DataSika now" }));
    await waitFor(() => expect(dataSikaSweep).toHaveBeenCalledTimes(1));
    expect(sendOrders).not.toHaveBeenCalled();
  });

  it("sends 10 at a time, one batch after another", async () => {
    sendOrders.mockImplementation(async (ids) => sent(ids));
    await sendAll();
    await waitFor(() => expect(sendOrders).toHaveBeenCalledTimes(3));
    expect(sendOrders.mock.calls.map((c) => c[0].length)).toEqual([10, 10, 5]);
    expect(new Set(sendOrders.mock.calls.flatMap((c) => c[0])).size).toBe(25);
  });

  it("stops at the first failed order and sends nothing after that batch", async () => {
    sendOrders.mockImplementationOnce(async (ids) => sent(ids)).mockImplementationOnce(async (ids) => ({ ok: true, results: ids.map((id, i) => ({ orderId: id, reference: id, outcome: i === 0 ? "failed" as const : "sent" as const, detail: i === 0 ? "DBH did not accept it: insufficient balance" : "Sent" })) }));
    await sendAll();
    await waitFor(() => expect(sendOrders).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(sendOrders).toHaveBeenCalledTimes(2);
  });

  it("stops when a request itself fails", async () => {
    sendOrders.mockImplementationOnce(async () => { throw new Error("Request timed out"); });
    await sendAll();
    await waitFor(() => expect(sendOrders).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(sendOrders).toHaveBeenCalledTimes(1);
  });
});
