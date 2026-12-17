import { describe, expect, it } from "vitest";
import { momoNumber, purposeLabel, sendFormProblem, type SendForm } from "./paystackSends";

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
