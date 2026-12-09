import { describe, expect, it } from "vitest";
import { orderSource } from "./orderSource";

describe("orderSource", () => {
  it("names our own site", () => {
    expect(orderSource({ order_reference: "YG-97BC6E9852" })).toEqual({ kind: "site", title: "Our site", detail: "datayego.com" });
  });
  it("names an agent's store order with the store", () => {
    expect(orderSource({ order_reference: "AG-E3D490C6D1", agent_id: "a", agents: { store_name: "Mbundle", slug: "mbundle" } }))
      .toEqual({ kind: "store", title: "Agent store", detail: "Mbundle" });
    expect(orderSource({ order_reference: "AG-1", agent_id: "a", agents: { store_name: "Kofi Data", parent_agent_id: "p" } }).detail).toBe("Kofi Data · sub-agent store");
  });
  it("names an agent buying for himself", () => {
    const s = orderSource({ order_reference: "YG-1", agent_id: "a", agents: { store_name: "Roxy's Data Store" } });
    expect(s.kind).toBe("own");
    expect(s.title).toBe("Agent's own buy");
    expect(s.detail).toBe("Roxy's Data Store · bought at agent price");
  });
  it("names an API order, even when an agent placed it", () => {
    expect(orderSource({ order_reference: "YG-2", api_client_id: "c", api_reference: "INV-77", agent_id: "a" }))
      .toEqual({ kind: "api", title: "API order", detail: "Seller's reference INV-77" });
  });
  it("falls back to the slug when the store has no name", () => {
    expect(orderSource({ order_reference: "AG-3", agent_id: "a", agents: { store_name: " ", slug: "kdata" } }).detail).toBe("kdata");
  });
});
