import { beforeEach, describe, expect, it, vi } from "vitest";

/* Which signed-in accounts pay through Moolre (5 Dec 2026): src/lib/moolreCheckout.ts */
const state = { user: "u1" as string | null, answer: { data: true as unknown, error: null as unknown }, asked: 0 };
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: state.user ? { user: { id: state.user } } : null } }) },
    // A supabase-js call is a thenable, never a plain Promise (see AGENTS.md).
    schema: () => ({ rpc: () => { state.asked++; return { then: (ok: (v: unknown) => unknown) => Promise.resolve(ok(state.answer)) }; } }),
  },
}));

import { forgetMoolreChoice, paysThroughMoolre } from "./moolreCheckout";

beforeEach(() => { forgetMoolreChoice(); state.user = "u1"; state.answer = { data: true, error: null }; state.asked = 0; });

describe("paysThroughMoolre", () => {
  it("is false without asking when nobody is signed in", async () => {
    state.user = null;
    expect(await paysThroughMoolre()).toBe(false);
    expect(state.asked).toBe(0);
  });

  it("follows the database and asks once a minute per account", async () => {
    expect(await paysThroughMoolre()).toBe(true);
    expect(await paysThroughMoolre()).toBe(true);
    expect(state.asked).toBe(1);
    state.user = "u2"; state.answer = { data: false, error: null };
    expect(await paysThroughMoolre()).toBe(false);
    expect(state.asked).toBe(2);
  });

  it("means the usual checkout on any error or odd answer", async () => {
    state.answer = { data: null, error: { message: "boom" } };
    expect(await paysThroughMoolre()).toBe(false);
    forgetMoolreChoice(); state.answer = { data: "true", error: null };
    expect(await paysThroughMoolre()).toBe(false);
  });
});
