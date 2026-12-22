import { describe, expect, it } from "vitest";
import { dayLabel, groupByDay, localDay, momoNumber, purposeLabel, sendFormProblem, SENT_KIND_FILTERS, SENT_STATE_FILTERS, type SendForm } from "./paystackSends";

const f: SendForm = { number: "0241234567", network: "mtn", amount: "150", purpose: "supplier_topup", supplier: "datasika", note: "" };
describe("Send money form", () => {
  it("reads the number", () => {
    expect(momoNumber("+233 24 123 4567")).toBe("0241234567");
    expect(momoNumber("12345")).toBeNull();
  });
  it("lets a full form through and names the first thing to fix", () => {
    expect(sendFormProblem(f, 312)).toBeNull();
    expect(sendFormProblem({ ...f, number: "" }, 312)).toContain("10-digit");
    expect(sendFormProblem({ ...f, network: null }, 312)).toContain("network");
    expect(sendFormProblem({ ...f, amount: "1.234" }, 312)).toContain("amount");
    expect(sendFormProblem({ ...f, purpose: null }, 312)).toContain("what the money is for");
    expect(sendFormProblem({ ...f, supplier: null }, 312)).toBe("Choose the supplier.");
    expect(sendFormProblem({ ...f, purpose: "expense", supplier: null }, 312)).toContain("short note");
    expect(sendFormProblem({ ...f, amount: "312" }, 312)).toBe("The Paystack balance is GH₵312.00. Top up first.");
    expect(sendFormProblem({ ...f, amount: "311" }, 312)).toBeNull();
  });
  it("labels each purpose", () => {
    expect(purposeLabel("to_bank2")).toBe("Move to Bank 2");
    expect(purposeLabel("nope")).toBe("Other");
  });
});

describe("Money sent history", () => {
  const at = (day: string, hm: string) => new Date(`${day}T${hm}:00`).toISOString();
  it("groups newest first by the device's day and adds up only what was paid", () => {
    const rows = [
      { created_at: at("2026-12-22", "12:06"), amount: 200, state: "success" },
      { created_at: at("2026-12-21", "15:49"), amount: "250.00", state: "failed" },
      { created_at: at("2026-12-21", "15:48"), amount: 250, state: "failed" },
      { created_at: at("2026-12-18", "08:09"), amount: "20.00", state: "success" },
      { created_at: at("2026-12-18", "07:00"), amount: 10.1, state: "success" },
      { created_at: at("2026-12-18", "06:00"), amount: 5, state: "reversed" },
    ];
    const g = groupByDay(rows);
    expect(g.map((d) => d.day)).toEqual(["2026-12-22", "2026-12-21", "2026-12-18"]);
    expect(g.map((d) => d.rows.length)).toEqual([1, 2, 3]);
    expect(g.map((d) => d.paid)).toEqual([200, 0, 30.1]);
  });
  it("labels today, yesterday, this year and older years", () => {
    const now = new Date("2026-12-22T12:00:00");
    expect(dayLabel("2026-12-22", now)).toBe("Today · 22 Dec");
    expect(dayLabel("2026-12-21", now)).toBe("Yesterday · 21 Dec");
    expect(dayLabel("2026-12-18", now)).toBe("Fri 18 Dec");
    expect(dayLabel("2025-12-31", now)).toBe("Wed 31 Dec 2025");
  });
  it("reads the day on the device clock", () => {
    expect(localDay(new Date("2026-12-22T12:00:00").toISOString())).toBe("2026-12-22");
  });
  it("offers the filters the database accepts", () => {
    expect(SENT_STATE_FILTERS.map((f) => f.value)).toEqual(["all", "paid", "failed"]);
    expect(SENT_KIND_FILTERS.map((f) => f.value)).toEqual(["all", "supplier_topup", "expense", "bank", "owner_withdrawal"]);
  });
});
