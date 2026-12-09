/* Where an order was bought, for the admin order card (owner, 9 Dec 2026: "we should be able to see how the order
   is bought, like agent own, agent store or just our own store"). An agent buying for himself from his dashboard gets
   a YG reference like our own orders; his customers' orders get AG references (same rule as AgentTag on Orders
   received). API orders carry api_client_id. */
export type OrderSourceKind = "site" | "store" | "own" | "api";

export interface OrderSourceInput {
  order_reference: string;
  agent_id?: string | null;
  api_client_id?: string | null;
  api_reference?: string | null;
  agents?: { store_name?: string | null; slug?: string | null; parent_agent_id?: string | null } | null;
}

export interface OrderSource { kind: OrderSourceKind; title: string; detail: string }

export function orderSource(o: OrderSourceInput): OrderSource {
  if (o.api_client_id) {
    return { kind: "api", title: "API order", detail: o.api_reference ? `Seller's reference ${o.api_reference}` : "Sent by a seller through our API" };
  }
  if (o.agent_id) {
    const store = o.agents?.store_name?.trim() || o.agents?.slug || "An agent";
    if (o.order_reference.toUpperCase().startsWith("AG-")) {
      return { kind: "store", title: "Agent store", detail: o.agents?.parent_agent_id ? `${store} · sub-agent store` : store };
    }
    return { kind: "own", title: "Agent's own buy", detail: `${store} · bought at agent price` };
  }
  return { kind: "site", title: "Our site", detail: "datayego.com" };
}
