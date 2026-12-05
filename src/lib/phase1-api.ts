import { supabase } from "@/integrations/supabase/client";
import { cached, isFresh } from "@/lib/requestCache";
import { bootstrapOnce } from "@/lib/bootstrap";
import { paysThroughMoolre } from "@/lib/moolreCheckout";

export const DATAMARTGH_NETWORK_CODES = {
  mtn: "YELLO",
  telecel: "TELECEL",
  airteltigo: "AT_PREMIUM",
} as const;

export type Phase1NetworkCode = keyof typeof DATAMARTGH_NETWORK_CODES;

export interface NumberVerificationResult {
  phoneNumber: string;
  network?: string;
  servable?: boolean;
  recommendation?: "sell_any" | "activate_first" | string;
  message?: string;
  cached?: boolean;
}

export interface GuestDataPaymentInput {
  productId: string;
  recipientPhone: string;
  guestEmail?: string;
  guestPhone?: string;
  supplierId?: string;
  /** Bought through an agent's store: the agent's price applies and the order is theirs. */
  agentSlug?: string;
  agentSelf?: boolean;
  /** A giveaway claim: the server prices the order from it (see campaign_claim). */
  campaignToken?: string;
  /** The customer ticked "this number is on the network I picked" for a number whose prefix points elsewhere (ported SIM). */
  prefixMismatchConfirmed?: boolean;
  managementToken?: string;
}

export interface WalletDepositInput {
  amount: number;
}

export interface WalletDataOrderInput {
  productId: string;
  recipientPhone: string;
  /** The supplier the customer chose in the shop. Omitted means "whichever
   *  the system ranks first". */
  supplierId?: string;
  /** An active agent buying from their dashboard: charged the agent price. */
  agentSelf?: boolean;
  /** The customer ticked "this number is on the network I picked" for a number whose prefix points elsewhere (ported SIM). */
  prefixMismatchConfirmed?: boolean;
}

export interface WalletDataOrderResponse {
  status: "success" | "needs_review";
  data: {
    orderId: string;
    orderReference: string;
    ledgerReference?: string;
    balanceAfter?: number;
    fulfillment?: unknown;
  };
  error?: string;
}

export interface PreparedOrderSummary {
  id: string;
  order_reference: string;
  recipient_phone: string;
  amount: number | string;
  currency: string;
  status: string;
  payment_status: string;
  payment_arrangement: "unselected" | "self" | "shared";
  selected_payment_method: "wallet" | "paystack" | null;
  payment_expires_at: string | null;
  created_at: string;
  updated_at: string;
  data_products: { name: string; capacity_gb?: number | string } | null;
  networks: { name: string; code: string } | null;
}

export interface PreparedOrderResult {
  existing: boolean;
  orderId: string;
  orderReference: string;
  amount?: number;
  recipientPhone?: string;
  expiresAt?: string;
}

export interface OrderPaymentActionResponse<T = unknown> {
  status: "success" | "needs_review";
  data?: T;
  error?: string;
}

export interface Phase1Product {
  id: string;
  app_product_code: string | null;
  name: string;
  validity: string | null;
  capacity_gb?: number | string | null;
  customer_price: number;
  network_id?: string;
  is_paused?: boolean;
  pause_reason?: string | null;
  agent_price?: number | null;
  store_default_price?: number | null;
}

export interface Phase1NetworkRow { id: string; code: string; name: string; is_paused: boolean; pause_reason: string | null }

interface Phase1ProductQuery {
  select: (columns: string) => Phase1ProductQuery;
  eq: (column: string, value: unknown) => Phase1ProductQuery;
  order: (column: string, options?: { ascending?: boolean }) => Phase1ProductQuery;
  then: PromiseLike<{ data: Phase1Product[] | null; error: { message: string } | null }>["then"];
}

interface Phase1SchemaClient {
  from: (table: "data_products") => Phase1ProductQuery;
}

export interface PaystackCheckoutResponse {
  status: "success";
  data: {
    authorizationUrl: string;
    accessCode: string;
    reference?: string;
    orderReference?: string;
    paymentReference?: string;
    managementToken?: string;
  };
}

export interface FunctionResult<T> {
  data: T | null;
  error: string | null;
  pendingOrderReference?: string;
}

async function invokePhase1Function<T>(
  name: string,
  options?: Parameters<typeof supabase.functions.invoke>[1],
): Promise<FunctionResult<T>> {
  const { data, error } = await supabase.functions.invoke<T>(name, options);

  if (!error) {
    return { data: data ?? null, error: null };
  }

  // On a non-2xx response, error.message is only the generic "Edge Function
  // returned a non-2xx status code" line; the function's real, human-written
  // message travels in the response body on error.context.
  let message = error.message ?? "Request failed";
  const context = (error as { context?: Response }).context;
  if (context && typeof context.clone === "function") {
    try {
      const body = (await context.clone().json()) as { error?: string; pendingOrderReference?: string };
      if (body?.pendingOrderReference) return { data: null, error: body.error ?? "You have an order awaiting payment.", pendingOrderReference: body.pendingOrderReference };
      if (body?.error) message = body.error;
    } catch {
      // Body was not JSON — keep the generic message.
    }
  }

  return { data: null, error: message };
}

export function createGuestDataPayment(input: GuestDataPaymentInput) {
  return invokePhase1Function<PaystackCheckoutResponse>("create-guest-data-payment", {
    body: input,
  });
}

export async function createWalletDeposit(input: WalletDepositInput) {
  // Accounts switched to Moolre (admins while it is tested) start the top-up there; same reply shape.
  if (await paysThroughMoolre()) return invokePhase1Function<PaystackCheckoutResponse>("moolre-pay", { body: { action: "deposit", amount: input.amount } });
  return invokePhase1Function<PaystackCheckoutResponse>("create-wallet-deposit", {
    body: input,
  });
}

export function createWalletDataOrder(input: WalletDataOrderInput) {
  return invokePhase1Function<WalletDataOrderResponse>("create-wallet-data-order", {
    body: input,
  });
}

// Prices and networks change a few times a week; one copy per 2 minutes per visitor is plenty. Checkout re-reads the
// price and the network pause on the server, so a cached copy can never charge a wrong price.
const CATALOG_TTL_MS = 2 * 60 * 1000;

async function loadPhase1ProductRows() {
  if (!isFresh("catalog:products", CATALOG_TTL_MS, true)) await bootstrapOnce();
  return cached("catalog:products", CATALOG_TTL_MS, async () => {
    const phase1Client = (supabase as unknown as { schema: (name: string) => Phase1SchemaClient }).schema("phase1");
    const { data, error } = await phase1Client
      .from("data_products")
      .select("id, app_product_code, name, validity, capacity_gb, customer_price, network_id, is_paused, pause_reason, agent_price, store_default_price")
      .eq("is_active", true)
      .order("display_order", { ascending: true });
    return { data: (data ?? []) as Phase1Product[], error: error?.message ?? null };
  }, { persist: true, keep: (r) => !r.error && r.data.length > 0 });
}

export async function loadPhase1Networks() {
  if (!isFresh("catalog:networks", CATALOG_TTL_MS, true)) await bootstrapOnce();
  return cached("catalog:networks", CATALOG_TTL_MS, async () => {
    const phase1Client = (supabase as unknown as { schema: (name: string) => { from: (t: string) => { select: (c: string) => PromiseLike<{ data: Phase1NetworkRow[] | null; error: { message: string } | null }> } } }).schema("phase1");
    const { data, error } = await phase1Client.from("networks").select("id, code, name, is_paused, pause_reason");
    return { data: data ?? [], error: error?.message ?? null };
  }, { persist: true, keep: (r) => !r.error && r.data.length > 0 });
}

export async function loadPhase1Products() {
  const [products, networks] = await Promise.all([loadPhase1ProductRows(), loadPhase1Networks()]);
  const { applyNetworkAvailability } = await import("./bundleAvailability");
  return { data: applyNetworkAvailability(products.data, networks.error ? [] : networks.data), error: products.error ?? networks.error };
}

/**
 * Supplier verification is intentionally not called directly from normal
 * frontend screens yet. DataMartGH proxy functions require an internal secret
 * so public traffic cannot burn supplier wallet/rate limits.
 */
export function mapNetworkToDataMartGH(network: Phase1NetworkCode) {
  return DATAMARTGH_NETWORK_CODES[network];
}

export function prepareDataOrder(input: WalletDataOrderInput) {
  return invokePhase1Function<OrderPaymentActionResponse<PreparedOrderResult>>("order-payment-action", {
    body: { action: "prepare", ...input },
  });
}

/** An unpaid order holding this number is closed by the server once its gateway confirms it wasn't paid (owner,
 *  19 Nov 2026). Error = a paid order for the number is still on its way (its message says so). Signed in only. */
export function clearUnpaidForNumber(phone: string, alsoMine = false) {
  return invokePhase1Function<{ status: string; data?: { closed: string[] } }>("unpaid-order-action", {
    body: { action: "clear_for_number", phone, alsoMine },
  });
}

export function listPendingOrders() {
  return invokePhase1Function<OrderPaymentActionResponse<PreparedOrderSummary[]>>("order-payment-action", {
    body: { action: "list_pending" },
  });
}

export async function orderPaymentAction<T = unknown>(
  action: string,
  orderReference: string,
  extra: Record<string, unknown> = {},
) {
  // Paying online from an account switched to Moolre (admins while it is tested): moolre-pay, same reply shape.
  if (action === "pay_paystack" && await paysThroughMoolre()) {
    return invokePhase1Function<OrderPaymentActionResponse<T>>("moolre-pay", { body: { action: "order", orderReference } });
  }
  return invokePhase1Function<OrderPaymentActionResponse<T>>("order-payment-action", {
    body: { action, orderReference, ...extra },
  });
}
