import { describe, expect, it } from "vitest";
import { gatewayBadge, moolreBadge, moolreConfirmText, moolreLine, moolreSavedText, splitFromProblem } from "./moolreSplit";

describe("moolreSplit", () => {
  it("names each mode", () => {
    expect(moolreBadge("off", 20)).toBe("Off");
    expect(moolreBadge("split", 20)).toBe("Split · GH₵20+");
    expect(moolreBadge("split", 22.5)).toBe("Split · GH₵22.50+");
    expect(moolreBadge("everyone", 20)).toBe("On");
    expect(moolreBadge("master", 20)).toBe("Testing");
    expect(gatewayBadge("split", "Paystack")).toBe("Paystack + Moolre");
    expect(gatewayBadge("everyone", "Paystack")).toBe("Moolre");
    expect(gatewayBadge("off", "Paystack")).toBe("Paystack");
  });

  it("says who takes what", () => {
    expect(moolreLine("split", 20, "Paystack")).toMatch(/^Payments of GH₵20 and above go through Moolre, smaller ones through Paystack\./);
    expect(moolreLine("split", 20, "Paystack")).toMatch(/Customers pay the same on both/);
    expect(moolreLine("off", 20, "Paystack")).toBe("Off. Paystack takes every payment.");
    expect(moolreConfirmText("split", 30, "Paystack")).toBe("Send payments of GH₵30 and above through Moolre, and smaller ones through Paystack?");
    expect(moolreConfirmText("off", 30, "Paystack")).toMatch(/^Stop Moolre\?/);
    expect(moolreSavedText("split", 20, "Paystack")).toBe("Split on: GH₵20 and above to Moolre, smaller to Paystack.");
  });

  it("checks the split amount", () => {
    expect(splitFromProblem("20")).toBeNull();
    expect(splitFromProblem("19.99")).toBeNull();
    expect(splitFromProblem(" 50 ")).toBeNull();
    expect(splitFromProblem("")).toMatch(/Enter an amount/);
    expect(splitFromProblem("abc")).toMatch(/Enter an amount/);
    expect(splitFromProblem("20.555")).toMatch(/Enter an amount/);
    expect(splitFromProblem("0")).toMatch(/GH₵1 to GH₵10,000/);
    expect(splitFromProblem("20000")).toMatch(/GH₵1 to GH₵10,000/);
  });
});
