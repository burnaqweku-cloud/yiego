import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Clock3, Copy, CreditCard, ListChecks, PauseCircle, WalletCards, Wifi, Zap } from "lucide-react";
import { toast } from "sonner";
import UnpaidOrderActions from "@/components/shop/UnpaidOrderActions";
import { attachPartnerToOrder } from "@/lib/partners";
import { forgetUnpaidReference, saveOrderToken, savedOrderToken, savedUnpaidReference } from "@/lib/unpaidOrders";
import { Button } from "@/components/ui/button";
import Modal from "@/components/ui/modal";
import { FlowFooter, FlowHeader, ProcessingView, SelectRow, SuccessView } from "./flow-parts";
import "./pay-options.css";
import { NETWORKS, type Bundle, type Network, type NetworkId } from "@/data/bundles";
import catalogSnapshot from "@/data/catalog.snapshot.json";
import ImportantNotice from "@/components/shop/ImportantNotice";
import { MTN_PAUSE_SHORT, MtnNotifyLink } from "@/components/shop/MtnPaused";
import { useMtnMaintenance } from "@/hooks/useMtnPaused";
import { WHATSAPP_CHANNEL_URL } from "@/lib/site";
import DeliveryProgress from "@/components/shop/DeliveryProgress";
import { useWallet } from "@/store/wallet";
import { useProfile } from "@/store/profile";
import { useAuth } from "@/store/auth-context";
import { friendPrices as loadFriendPrices, recordDevice } from "@/lib/referrals";
import { networkForNumber, NUMBER_NETWORK_LABEL } from "@/lib/numberNetwork";
import { checkNumbersFull, isMtn, STATUS_COPY, type CheckResult } from "@/lib/mtnCheck";
import { Check, Clock } from "lucide-react";
import { formatGHS } from "@/lib/format";
import { paystackFee } from "@/lib/fees";
import { claimGuestPromotion, preparePromotionOrder, usePromoPrices } from "@/lib/promotions";
import { trackPromoEvent, trackPromotion } from "@/lib/promotionAnalytics";
import { watchOrderForPush } from "@/lib/push";
import { trackTikTokPayment } from "@/lib/tiktokPixel";
import { trackMetaPayment } from "@/lib/metaPixel";
import { trackGooglePurchase } from "@/lib/googleTag";
import {
  clearUnpaidForNumber,
  createGuestDataPayment,
  listPendingOrders,
  loadPhase1Products,
  loadPhase1Networks,
  type Phase1NetworkRow,
  orderPaymentAction,
  prepareDataOrder,
  type Phase1Product,
  type PreparedOrderSummary,
} from "@/lib/phase1-api";

type Step = "network" | "bundle" | "phone" | "review" | "recovery" | "pending" | "processing" | "success";
type PaymentMethod = "wallet" | "paystack";

/** Where the flow should open when the shop already knows what the shopper
 *  wants. `bundle` identifies a row only — price, validity and product id are
 *  still resolved from the flow's own catalogue load, so there is one source
 *  of truth for what actually gets ordered. Omit it and the flow opens exactly
 *  where it always has. */
export type BuyPreselect =
  { kind: "bundle"; networkId: NetworkId; productCode: string; campaign?: { token: string; price: number; phone: string; title: string }; promotion?: { productId: string; price: number } };

interface ActiveOrder {
  id?: string;
  orderReference: string;
  recipientPhone: string;
  amount: number;
  networkName: string;
  bundleName: string;
  expiresAt: string | null;
  paymentArrangement?: string;
  paymentStatus?: string;
  status?: string;
}

function netShort(n: Network): string {
  if (n.id === "at") return "AT";
  return n.name.slice(0, 3).toUpperCase();
}

function NetLogo({ network }: { network: Network }) {
  return <span className="onyx-netlogo grid h-11 w-11 shrink-0 place-items-center rounded-xl border bg-white/[0.03] text-[12px] font-bold" style={{ color: network.color, borderColor: `${network.color}55` }}>{netShort(network)}</span>;
}

function BundleTag({ tag }: { tag: NonNullable<Bundle["tag"]> }) {
  return <span className="rounded-full border border-primary-glow/20 bg-primary/[0.12] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.05em] text-primary-glow">{tag}</span>;
}

/** The catalogue stores "Supplier terms" when the network sets the window
 *  itself — say that in words a customer understands. Display only. */
function validityLabel(validity: string): string {
  if (/supplier terms/i.test(validity)) return "Validity set by the network";
  return /no expiry|non.?expiry/i.test(validity) ? "No expiry" : `Valid ${validity}`;
}

function expiryLabel(value: string | null) {
  if (!value) return "No expiry recorded";
  const ms = new Date(value).getTime() - Date.now();
  if (ms <= 0) return "Expired";
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.max(1, Math.floor((ms % 3_600_000) / 60_000));
  return hours > 0 ? `${hours}h ${minutes}m remaining` : `${minutes}m remaining`;
}

function pendingToActive(order: PreparedOrderSummary): ActiveOrder {
  return {
    id: order.id,
    orderReference: order.order_reference,
    recipientPhone: order.recipient_phone,
    amount: Number(order.amount),
    networkName: order.networks?.name ?? "Network",
    bundleName: order.data_products?.name ?? "Data bundle",
    expiresAt: order.payment_expires_at,
    paymentArrangement: order.payment_arrangement,
    paymentStatus: order.payment_status,
    status: order.status,
  };
}


export interface AgentStoreContext { slug: string; name: string; prices: Record<string, number>; /** The agent buying for themselves: charged the agent price, no earnings. */ self?: boolean; /** The store's own WhatsApp link, for "know when MTN is back" (never our channel in a store). */ whatsappUrl?: string | null }

/** One payment choice on "Review & pay": a radio row that is clearly highlighted when chosen (pay-options.css). */
function PayOption({ on, onPick, icon, title, note }: { on: boolean; onPick: () => void; icon: ReactNode; title: string; note: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} data-on={on ? "" : undefined} className="yg-payopt">
      <span className="yg-payopt__icon" aria-hidden="true">{icon}</span>
      <span className="yg-payopt__text"><b>{title}</b><small>{note}</small></span>
      <span className="yg-payopt__tick" aria-hidden="true">{on && <Check size={13} strokeWidth={3.4} />}</span>
    </button>
  );
}

export default function BuyDataFlow({ open, preselect, onClose, onAddMoney, agent }: { open: boolean; preselect?: BuyPreselect | null; onClose: () => void; onAddMoney: () => void; agent?: AgentStoreContext | null }) {
  // In an agent's store the customer never meets our name (AGENTS.md): plain "Wallet" there.
  const inStore = Boolean(agent && !agent.self);
  const { balance, refresh: refreshWallet } = useWallet();
  const { profile } = useProfile();
  const auth = useAuth();
  const user = auth.user;
  // In an agent's store everyone checks out as a guest through Paystack: the
  // agent's prices apply and wallets don't. Signed-in users still get their email prefilled.
  // The agent buying for themselves from the dashboard is the exception: they are
  // signed in, pay from their own wallet (no fee) or Paystack, at the agent price.
  const selfBuy = Boolean(agent?.self) && auth.isAuthenticated;
  const isAuthenticated = auth.isAuthenticated && (!agent || selfBuy);
  const [step, setStep] = useState<Step>("network");
  const [network, setNetwork] = useState<Network | null>(null);
  const [bundle, setBundle] = useState<Bundle | null>(null);
  // The build-time catalogue snapshot is the first render, so a tapped bundle shows its number box at once; the
  // live catalogue replaces it as soon as it arrives.
  const [products, setProducts] = useState<Phase1Product[]>(() => (catalogSnapshot.products as Phase1Product[]).map(p => ({ ...p, is_paused: true, pause_reason: "Checking availability…" })));
  // Invited customer, first order: the invite offer (one bundle at a set price). Decided by the server; this only affects what is displayed.
  const [friendPrices, setFriendPrices] = useState<Record<string, number>>({});
  const [networkRows, setNetworkRows] = useState<Phase1NetworkRow[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState<string | null>(null);
  // The live catalogue has answered for this opening (the snapshot rows all read "Checking availability…" until then).
  const [liveReady, setLiveReady] = useState(false);
  // A bundle tapped elsewhere (home board, store card) that turns out to be paused: say so on the network menu instead
  // of waiting for it for ever (29 Nov 2026: MTN was paused and the sheet only span).
  const [pausedPick, setPausedPick] = useState<{ network: string; size: string; reason: string } | null>(null);
  // MTN paused with the MTN notice on (28 Dec 2026, owner): the menu says so at the top with a "get notified" WhatsApp
  // row: our channel on the main site and for agents buying for themselves, the store's own WhatsApp (or none) in a store.
  const mtnNotice = useMtnMaintenance();
  const mtnNotify = agent && !agent.self
    ? (agent.whatsappUrl ? { href: agent.whatsappUrl, note: `Follow ${agent.name} on WhatsApp for the first update.` } : null)
    : { href: WHATSAPP_CHANNEL_URL, note: undefined };
  const [phone, setPhone] = useState(profile.phone);
  const [guestEmail, setGuestEmail] = useState(profile.email);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("wallet");
  const [activeOrder, setActiveOrder] = useState<ActiveOrder | null>(null);
  const [pendingOrders, setPendingOrders] = useState<PreparedOrderSummary[]>([]);
  const [highlightOrder, setHighlightOrder] = useState<string | null>(null);
  const [unpaidReference, setUnpaidReference] = useState<string | null>(null);
  const [receiptRef, setReceiptRef] = useState<string | null>(null);
  // Promotion link prices (main site only). The server decides at checkout; this only drives what is shown.
  const promoPrices = usePromoPrices(user?.id ?? null, !agent);
  const [guestPromoToken, setGuestPromoToken] = useState<string | null>(null);
  const [promoDeclined, setPromoDeclined] = useState<Set<string>>(new Set());

  useEffect(() => {
    setStep("network"); setNetwork(null); setBundle(null); setPhone(profile.phone); setPausedPick(null);
    setGuestEmail(user?.email ?? profile.email); setPaymentMethod("wallet");
    setGuestPromoToken(null); setPromoDeclined(new Set());
    // Opening the shop is a new-checkout choice. Recover an unpaid order only
    // after its own recipient is entered; never let another number block it.
    setUnpaidReference(null);
    setActiveOrder(null); setHighlightOrder(null); setReceiptRef(null);
    if (open && auth.isAuthenticated && !agent) { void recordDevice().then(loadFriendPrices).then(setFriendPrices, () => setFriendPrices({})); } else setFriendPrices({});
  }, [open, profile.email, profile.phone, user?.email, auth.isAuthenticated, agent]);

  useEffect(() => {
    let mounted = true;
    if (!open) { setLiveReady(false); return; }
    void loadPhase1Networks().then((r) => setNetworkRows(r.data));
    void loadPhase1Products().then((result) => {
      if (!mounted) return;
      if (result.data.length) { setProducts(result.data); setProductsError(null); }
      else setProducts((have) => { if (have.length) return have; setProductsError(result.error ? "Bundles are temporarily unavailable. Please try again." : "No data bundles are available right now."); return have; });
      setProductsLoading(false);
      setLiveReady(true);
    });
    if (isAuthenticated) void refreshPending();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isAuthenticated]);


  // Opened on a specific bundle from the shop grid: skip the network and bundle
  // steps. If the row has since left the catalogue we simply stay on step one
  // rather than ordering something the shopper did not pick.
  useEffect(() => {
    if (!open || preselect?.kind !== "bundle") return;
    if (products.length === 0) return;
    const chosenNetwork = NETWORKS.find((n) => n.id === preselect.networkId);
    const chosenBundle = bundlesFor(preselect.networkId).find((b) => b.id === preselect.productCode);
    if (!chosenNetwork || !chosenBundle) { if (liveReady) setPausedPick({ network: chosenNetwork?.name ?? "That", size: "bundle", reason: "It is not on sale right now." }); return; }
    if (chosenBundle.unavailable) {
      setStep("network"); setNetwork(null); setBundle(null);
      // Only the live answer decides; the snapshot marks every bundle "Checking availability…" until it arrives.
      if (liveReady) setPausedPick({ network: chosenNetwork.name, size: chosenBundle.size, reason: chosenBundle.unavailable });
      return;
    }
    setPausedPick(null);
    setNetwork(chosenNetwork);
    setBundle(chosenBundle);
    if (preselect.campaign) setPhone(preselect.campaign.phone);
    setStep("phone");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselect, products, liveReady]);

  const digits = phone.replace(/\D/g, "");
  const phoneValid = digits.length === 10 && digits.startsWith("0");
  // MTN only: is this number approved for instant delivery? Shown before they pay; never blocks the order.
  const [mtnCheck, setMtnCheck] = useState<CheckResult | null>(null);
  useEffect(() => {
    setMtnCheck(null);
    if (!(network?.id === "mtn" && phoneValid && isMtn(digits))) return;
    let live = true;
    const t = setTimeout(() => { checkNumbersFull([digits]).then(({ results }) => { if (live) setMtnCheck(results[0] ?? null); }).catch(() => { /* quiet: the check is advisory */ }); }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [digits, phoneValid, network?.id]);
  // Ported SIMs keep their old prefix (an 024 number can be on AirtelTigo). When the prefix points to a
  // different network than the one picked, ask first, before any payment, instead of failing after it.
  const detectedNetwork = phoneValid ? networkForNumber(digits) : null;
  const prefixMismatch = Boolean(network && detectedNetwork && detectedNetwork !== network.id);
  const [prefixOk, setPrefixOk] = useState(false);
  useEffect(() => { setPrefixOk(false); }, [digits, network?.id]);
  useEffect(() => { setGuestPromoToken(null); }, [digits, bundle?.id]);
  const prefixConfirmed = prefixMismatch && prefixOk;
  // Promo-link tracking: each step is reported once as it is reached. A no-op for anyone who did not arrive through the link.
  const promoStep = useRef("");
  useEffect(() => {
    if (!open || agent) { promoStep.current = ""; return; }
    const key = `${step}:${network?.id ?? ""}:${bundle?.id ?? ""}:${activeOrder?.orderReference ?? ""}:${unpaidReference ?? ""}`;
    if (promoStep.current === key) return;
    promoStep.current = key;
    if (step === "network") void trackPromoEvent("flow_opened");
    else if (step === "bundle" && network) void trackPromoEvent("network_selected", { network: network.name });
    else if (step === "phone" && network && bundle) void trackPromoEvent("bundle_selected", { network: network.name, bundle: products.find((p) => (p.app_product_code ?? p.id) === bundle.id)?.name ?? `${network.name} ${bundle.size}`, price: bundle.price });
    else if (step === "review") void trackPromoEvent("review_shown", { bundle: network && bundle ? `${network.name} ${bundle.size}` : activeOrder?.bundleName, amount: activeOrder?.amount ?? bundle?.price, order_reference: activeOrder?.orderReference });
    else if (step === "recovery" && unpaidReference) void trackPromoEvent("unpaid_order_shown", { order_reference: unpaidReference });
  }, [open, agent, step, network, bundle, activeOrder, unpaidReference, products]);
  const promoMtn = useRef("");
  useEffect(() => {
    if (!open || agent || step !== "phone" || !mtnCheck) return;
    const key = `${mtnCheck.msisdn}:${mtnCheck.status}`;
    if (promoMtn.current === key) return;
    promoMtn.current = key;
    void trackPromoEvent("mtn_check", { status: mtnCheck.status });
  }, [open, agent, step, mtnCheck]);
  // Guests may leave the email empty: the order reference is shown on screen and the order can be tracked by phone.
  const emailValid = guestEmail.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail.trim());
  const campaign = preselect?.kind === "bundle" ? preselect.campaign : undefined;
  const promotion = preselect?.kind === "bundle" ? preselect.promotion : undefined;
  const price = activeOrder?.amount ?? (promotion && bundle ? promotion.price : campaign && bundle ? campaign.price : bundle?.price) ?? 0;
  const canPay = balance >= price;
  // A Paystack payment (guest, or a signed-in user choosing Paystack) carries a
  // 4% fee on top of the bundle price. Paying from the wallet has no fee.
  const feeApplies = !isAuthenticated || paymentMethod === "paystack";
  const fee = feeApplies ? paystackFee(price) : 0;
  const payTotal = Math.round((price + fee) * 100) / 100;

  /* The bundles for a network, at the price this shopper pays. */
  function bundlesFor(networkId: Network["id"]): Bundle[] {
    const prefix = networkId === "mtn" ? "mtn" : networkId === "telecel" ? "tel" : "at";
    return products.filter((product) => product.app_product_code?.startsWith(prefix)).map((product) => ({
      id: product.app_product_code ?? product.id,
      size: product.name.replace(/^.*?—\s*/, ""),
      validity: product.validity ?? "Supplier terms",
      price: preselect?.kind === "bundle" && preselect.promotion?.productId === product.id ? preselect.promotion.price : promoPriceFor(product.id) ?? basePrice(product),
      wasPrice: !agent && promoPriceFor(product.id) == null && friendPrices[product.id] != null && friendPrices[product.id] < Number(product.customer_price) ? Number(product.customer_price) : undefined,
      tag: !agent && Number(product.customer_price) <= 10 ? "Popular" : !agent && Number(product.customer_price) >= 40 ? "Best value" : undefined,
      unavailable: product.is_paused ? (product.pause_reason ?? "Currently unavailable. Please try again later.") : undefined,
    }));
  }
  function basePrice(product: Phase1Product): number {
    return agent ? Number(agent.prices[product.id] ?? product.customer_price) : Number(friendPrices[product.id] ?? product.customer_price);
  }
  function promoPriceFor(productId: string): number | null {
    if (agent || campaign || promoDeclined.has(productId)) return null;
    return promoPrices[productId] ?? null;
  }
  const productForBundle = (b: Bundle | null) => (b ? products.find((p) => (p.app_product_code ?? p.id) === b.id) ?? null : null);
  // Promotion prices can land after a bundle was picked: keep the chosen bundle's price in step until an order exists.
  useEffect(() => {
    if (!bundle || activeOrder || !network) return;
    const fresh = bundlesFor(network.id).find((b) => b.id === bundle.id);
    if (fresh && fresh.price !== bundle.price) setBundle(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promoPrices, promoDeclined, friendPrices]);
  /** The offer isn't available for this device/number/account: drop to the normal price, without blocking. */
  function declinePromo(productId: string) {
    setGuestPromoToken(null);
    setPromoDeclined((have) => new Set(have).add(productId));
    void trackPromoEvent("promo_declined");
    const product = products.find((p) => p.id === productId);
    if (bundle && product) setBundle({ ...bundle, price: basePrice(product) });
    toast.info("The special price has already been used on this phone, number or account, so the normal price applies.");
  }

  async function refreshPending() {
    if (!isAuthenticated) return;
    const result = await listPendingOrders();
    if (!result.error && result.data?.data) {
      // Keep account orders available under Pending orders without hijacking a
      // new checkout for a different recipient.
      setPendingOrders(result.data.data);
    }
  }

  /** The first-purchase offer allows one unpaid order per account and per number. An unpaid one in the way is closed
   *  by the server (after a gateway check) and the offer tried once more; a paid one still on its way is reported. */
  async function promoOrder(productId: string) {
    const first = await preparePromotionOrder(productId, digits, prefixConfirmed);
    const message = first.error?.message ?? "";
    if (!(message.includes("unpaid_order") || message.includes("recipient_order_open"))) return first;
    const cleared = await clearUnpaidForNumber(digits, true);
    if (cleared.error) return { data: null, error: { message: `phone_has_paid_open_order: ${cleared.error}` } };
    return preparePromotionOrder(productId, digits, prefixConfirmed);
  }

  async function continueFromPhone() {
    if (!network || !bundle || !phoneValid || (prefixMismatch && !prefixOk)) return;
    // An unpaid earlier order for this number never stops a new one (owner, 19 Nov 2026): the server closes it by
    // itself after checking with the gateway that it wasn't paid. Only a paid order still on its way holds the number.
    if (!agent) void trackPromoEvent("checkout_clicked", { phone: digits, network: network.name, bundle: `${network.name} ${bundle.size}`, price: bundle.price, different_network_prefix: prefixMismatch || undefined, signed_in: isAuthenticated });
    if (promotion) {
      if (!isAuthenticated) { toast.error("Sign in to purchase this offer."); return; }
      setStep("processing");
      const result = await promoOrder(promotion.productId);
      if (result.error || !result.data) {
        const message = result.error?.message ?? "";
        toast.error(message.includes("already_purchased") ? "This offer is for your first purchase only. Visit the shop for normal prices." : message.includes("phone_has_paid_open_order") ? message.replace(/^phone_has_paid_open_order:\s*/, "") : message.includes("promotion_closed") ? "This promotion is not available right now." : "Couldn’t prepare this offer. Refresh and try again.");
        setStep("phone"); return;
      }
      const prepared = result.data;
      setActiveOrder({ id: prepared.orderId, orderReference: prepared.orderReference, recipientPhone: prepared.recipientPhone, amount: Number(prepared.amount), networkName: network.name, bundleName: bundle.size, expiresAt: prepared.expiresAt, paymentArrangement: "self", paymentStatus: "pending", status: "awaiting_payment" });
      setPaymentMethod("paystack"); setStep("review"); return;
    }
    const promoProduct = productForBundle(bundle);
    const promoActive = Boolean(promoProduct && promoPriceFor(promoProduct.id) != null);
    if (promoActive && promoProduct && !isAuthenticated) {
      setStep("processing");
      void trackPromotion("checkout_clicked");
      const claim = await claimGuestPromotion(promoProduct.id, digits);
      if (claim.data?.eligible && claim.data.token) { setGuestPromoToken(claim.data.token); void trackPromoEvent("promo_applied", { price: claim.data.price }); }
      else declinePromo(promoProduct.id);
      setStep("review"); return;
    }
    if (promoActive && promoProduct && isAuthenticated) {
      setStep("processing");
      void trackPromotion("checkout_clicked");
      const result = await promoOrder(promoProduct.id);
      if (!result.error && result.data) {
        const prepared = result.data;
        void trackPromoEvent("promo_applied", { price: Number(prepared.amount), order_reference: prepared.orderReference });
        setActiveOrder({ id: prepared.orderId, orderReference: prepared.orderReference, recipientPhone: prepared.recipientPhone, amount: Number(prepared.amount), networkName: network.name, bundleName: bundle.size, expiresAt: prepared.expiresAt, paymentArrangement: "self", paymentStatus: "pending", status: "awaiting_payment" });
        setPaymentMethod("paystack"); setStep("review"); return;
      }
      const message = result.error?.message ?? "";
      if (message.includes("phone_has_paid_open_order")) { toast.error(message.replace(/^phone_has_paid_open_order:\s*/, "")); setStep("phone"); return; }
      if (message.includes("unpaid_order") || message.includes("recipient_order_open")) { toast.error("Couldn’t prepare this order. Refresh and try again."); setStep("phone"); return; }
      if (!message.includes("not_eligible")) { toast.error("Couldn’t prepare this order. Refresh and try again."); setStep("phone"); return; }
      declinePromo(promoProduct.id);
      // fall through to a normal-price order
    }
    if (!isAuthenticated) { setStep("review"); return; }
    setStep("processing");
    const prepare = () => prepareDataOrder({ productId: bundle.id, recipientPhone: digits, agentSelf: selfBuy || undefined, prefixMismatchConfirmed: prefixConfirmed || undefined });
    let result = await prepare();
    // The number is held by an earlier order: an unpaid one is closed by the server (after a gateway check) and the
    // order prepared again; a paid one still on its way is said so, and nothing new is made.
    if (!result.error && result.data?.data?.existing) {
      const cleared = await clearUnpaidForNumber(digits);
      if (cleared.error) { toast.error(cleared.error); setStep("phone"); return; }
      result = await prepare();
    }
    if (result.error || !result.data?.data) {
      toast.error(result.error ?? result.data?.error ?? "Could not create the order"); setStep("phone"); return;
    }
    const prepared = result.data.data;
    if (!agent && !prepared.existing) void trackPromoEvent("order_created", { order_reference: prepared.orderReference, amount: Number(prepared.amount ?? bundle.price) });
    if (prepared.existing) {
      await refreshPending(); setHighlightOrder(prepared.orderReference); setUnpaidReference(prepared.orderReference); setStep("recovery"); return;
    }
    setActiveOrder({ orderReference: prepared.orderReference, recipientPhone: digits, amount: Number(prepared.amount ?? bundle.price), networkName: network.name, bundleName: bundle.size, expiresAt: prepared.expiresAt ?? null, paymentArrangement: "unselected", paymentStatus: "pending", status: "awaiting_payment" });
    setStep("review");
  }

  async function runOrderAction(action: string, order = activeOrder) {
    if (!order) return;
    setStep("processing");
    // Both links are tied to the order before the browser leaves for the payment page; each gives up after 2.5 s.
    if (!agent && action.startsWith("pay_")) await Promise.all([
      attachPartnerToOrder(order.orderReference, savedOrderToken(order.orderReference) || null),
      trackPromoEvent("payment_started", { order_reference: order.orderReference, method: action === "pay_wallet" ? "wallet" : "online", amount: order.amount }),
      watchOrderForPush(order.orderReference),
    ]);
    if (!agent && action === "cancel") void trackPromoEvent("order_cancelled", { order_reference: order.orderReference });
    const result = await orderPaymentAction<{ authorizationUrl?: string; orderReference?: string }>(action, order.orderReference);
    if (result.error || result.data?.error) {
      toast.error(result.data?.error ?? result.error ?? "The order action failed");
      setStep(action === "cancel" ? "pending" : "review"); return;
    }
    if (action === "pay_paystack" && result.data?.data?.authorizationUrl) {
      window.location.assign(result.data.data.authorizationUrl); return;
    }
    if (action === "cancel") { forgetUnpaidReference(order.orderReference); setActiveOrder(null); setUnpaidReference(null); setBundle(null); await refreshPending(); setStep(network ? "bundle" : "network"); toast.success("Order cancelled. Choose another bundle."); return; }
    if (action === "pay_wallet") {
      void refreshWallet();
      void trackTikTokPayment({ reference: order.orderReference, network: order.networkName, product: order.bundleName });
      void trackMetaPayment({ reference: order.orderReference, network: order.networkName, product: order.bundleName, value: order.amount });
      void trackGooglePurchase({ reference: order.orderReference, network: order.networkName, product: order.bundleName, value: order.amount });
    }
    setReceiptRef(order.orderReference); setStep("success");
  }

  async function startGuestPaystack() {
    if (!bundle || !emailValid) { toast.error("That email doesn't look right. Fix it, or leave it empty."); return; }
    setStep("processing");
    if (!agent) void trackPromoEvent("pay_tapped", { method: "online", guest: true, email_given: guestEmail.trim() !== "" });
    const result = await createGuestDataPayment({ productId: bundle.id, recipientPhone: digits, guestEmail: guestEmail.trim(), guestPhone: digits, campaignToken: campaign?.token ?? guestPromoToken ?? undefined, agentSlug: agent?.slug, agentSelf: agent?.self ? true : undefined, prefixMismatchConfirmed: prefixConfirmed || undefined, managementToken: savedOrderToken(savedUnpaidReference(digits)) || undefined });
    if (result.pendingOrderReference) { setUnpaidReference(result.pendingOrderReference); setStep("recovery"); return; }
    if (result.error || !result.data?.data?.authorizationUrl) { toast.error(result.error ?? "Could not start payment. Please try again."); setStep("review"); return; }
    if (result.data.data.orderReference && result.data.data.managementToken) saveOrderToken(result.data.data.orderReference, result.data.data.managementToken, digits);
    if (!agent && result.data.data.orderReference) await Promise.all([
      attachPartnerToOrder(result.data.data.orderReference, result.data.data.managementToken ?? null),
      trackPromoEvent("payment_started", { order_reference: result.data.data.orderReference, method: "online", guest: true }),
      watchOrderForPush(result.data.data.orderReference),
    ]);
    window.location.assign(result.data.data.authorizationUrl);
  }

  function chooseAfterCancellation() {
    setUnpaidReference(null); setActiveOrder(null); setBundle(null);
    void refreshPending(); setStep(network ? "bundle" : "network");
    toast.success("Unpaid order cancelled. Choose your bundle.");
  }

  const reviewRows = useMemo(() => {
    if (activeOrder) return [
      { label: "Network", value: activeOrder.networkName },
      { label: "Bundle", value: activeOrder.bundleName },
      { label: "Recipient", value: activeOrder.recipientPhone },
    ];
    return [
      { label: "Network", value: network?.name ?? "" },
      { label: "Bundle", value: bundle ? `${bundle.size} · ${validityLabel(bundle.validity).toLowerCase()}` : "" },
      { label: "Recipient", value: digits },
      ...(!isAuthenticated ? [{ label: "Receipt email", value: guestEmail.trim() || "None (track by phone number)" }] : []),
    ];
  }, [activeOrder, bundle, digits, guestEmail, isAuthenticated, network]);

  // A preselected bundle (store card, giveaway) lands straight on its own step; never flash the menu while it settles.
  const settling = open && preselect?.kind === "bundle" && step === "network" && !network && !unpaidReference && !pausedPick;
  return <Modal open={open} onClose={onClose} label="Buy data">
    {settling && <div className="flex min-h-[220px] items-center justify-center px-5 py-10"><div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-label="Loading" /></div>}
    {!settling && step === "network" && <><FlowHeader title="Buy data" subtitle="Choose what you want to do" onClose={onClose} /><div className="space-y-2.5 px-5 pb-6 pt-4">
      {liveReady && mtnNotice && Boolean(networkRows.find((x) => x.code === "mtn")?.is_paused) && (!pausedPick || pausedPick.network === "MTN") ? <div className="flex gap-3 rounded-xl border border-amber/30 bg-amber/[0.08] p-3.5" role="status"><PauseCircle size={18} className="mt-0.5 shrink-0 text-amber" /><div className="min-w-0 flex-1"><p className="text-[13.5px] font-semibold text-foreground">{pausedPick ? `MTN ${pausedPick.size} is paused for now` : "MTN is paused for now"}</p><p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">{MTN_PAUSE_SHORT} You can choose another network below.</p>{mtnNotify && <MtnNotifyLink href={mtnNotify.href} note={mtnNotify.note} />}</div></div>
      : pausedPick && <div className="flex gap-3 rounded-xl border border-amber/30 bg-amber/[0.08] p-3.5" role="status"><PauseCircle size={18} className="mt-0.5 shrink-0 text-amber" /><div className="min-w-0"><p className="text-[13.5px] font-semibold text-foreground">{pausedPick.network} {pausedPick.size} is paused for now</p><p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">{pausedPick.reason === "Checking availability…" ? "Please check back soon." : pausedPick.reason} You can choose another network below.</p></div></div>}
      {productsLoading && <p className="px-1 pb-2 text-[12px] text-faint-foreground">Loading available bundles...</p>}
      {productsError && <p className="rounded-xl border border-danger/20 bg-danger/[0.08] p-3 text-xs text-ink-rose">{productsError}</p>}
      {!productsError && NETWORKS.map((n) => { const row = networkRows.find((x) => x.code === n.id); const paused = row?.is_paused ? (row.pause_reason ?? "Currently unavailable. Please try again later.") : null; return <SelectRow key={n.id} disabled={Boolean(paused)} onClick={() => { setNetwork(n); setBundle(null); setStep("bundle"); }} leading={<NetLogo network={n} />} title={n.name} subtitle={paused ?? "Data bundles"} trailing={paused ? <span className="text-[11px] font-semibold text-amber">Unavailable</span> : <ChevronRight size={18} className="text-faint-foreground" />} />; })}
      {isAuthenticated && pendingOrders.length > 0 && <><div className="my-3 border-t border-white/[0.06]" /><SelectRow onClick={() => setStep("pending")} leading={<span className="onyx-tile-icon"><ListChecks size={18} /></span>} title="Pending orders" subtitle={`${pendingOrders.length} active order${pendingOrders.length === 1 ? "" : "s"} to continue or track`} trailing={<ChevronRight size={18} className="text-faint-foreground" />} /></>}
    </div></>}

    {!settling && step === "bundle" && network && <><FlowHeader title={`${network.name} bundles`} subtitle="Choose a data bundle" onBack={() => setStep("network")} onClose={onClose} /><div className="space-y-2.5 px-5 pb-6 pt-4">{bundlesFor(network.id).some((b) => b.wasPrice != null && friendPrices[products.find((p) => (p.app_product_code ?? p.id) === b.id)?.id ?? ""] != null) && <div className="rounded-xl border border-primary-glow/25 bg-primary/[0.08] px-3.5 py-2.5 text-[12.5px] leading-5 text-foreground"><b>Your invite price.</b> You were invited, so the bundle marked below is at a special price on your first order.</div>}{bundlesFor(network.id).map((b) => <SelectRow key={b.id} disabled={Boolean(b.unavailable)} onClick={() => { setBundle(b); setStep("phone"); }} leading={<span className="onyx-tile-icon"><Wifi size={18} /></span>} title={<span className="flex items-center gap-2">{b.size}{b.tag && !b.unavailable && <BundleTag tag={b.tag} />}</span>} subtitle={b.unavailable ?? validityLabel(b.validity)} trailing={b.unavailable ? <span className="text-[11px] font-semibold text-amber">Unavailable</span> : <span className="text-right"><span className="font-display text-[15px] font-semibold text-white">{formatGHS(b.price)}</span>{b.wasPrice != null && <span className="block text-[10.5px] text-faint-foreground line-through">{formatGHS(b.wasPrice)}</span>}</span>} />)}</div></>}

    {step === "phone" && network && bundle && <><FlowHeader title={campaign ? "Giveaway" : "Who gets the data?"} subtitle={`${network.name} ${bundle.size} · ${formatGHS(campaign ? campaign.price : bundle.price)}`} onBack={campaign ? onClose : () => setStep("bundle")} onClose={onClose} /><div className="space-y-4 px-5 pb-2 pt-5"><div><label htmlFor="buydata-phone" className="text-[13px] font-semibold text-foreground">Phone number receiving the data</label><input id="buydata-phone" className="onyx-field mt-2 text-[16px] tracking-wide" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="024 000 0000" readOnly={Boolean(campaign)} />{campaign && <p className="mt-1.5 text-[12px] text-primary-glow">Giveaway price {formatGHS(campaign.price)} for this number. The number was fixed when you claimed.</p>}{phone.length > 0 && !phoneValid && <p className="mt-1.5 text-[12px] text-danger">Enter a valid 10-digit Ghana number.</p>}<p className="mt-2 text-[12px] leading-5 text-muted-foreground">Check this number carefully. It must be on {network.name}. A bundle sent to the wrong number can't be reversed or refunded.</p>{prefixMismatch && network && detectedNetwork && <div className="mt-3 rounded-xl border border-amber/30 bg-amber/[0.07] p-3.5"><p className="text-[13px] font-semibold leading-5 text-amber">This number looks like {NUMBER_NETWORK_LABEL[detectedNetwork]}. Is it on {network.name} (ported)?</p><p className="mt-1 text-[12px] leading-5 text-muted-foreground">Some numbers moved to another network and kept their old prefix. If this one is really on {network.name}, tick the box below. If you're not sure, change the number or pick {NUMBER_NETWORK_LABEL[detectedNetwork]} instead, because a bundle sent to the wrong network can't be reversed.</p><label className="mt-2.5 flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-foreground"><input type="checkbox" checked={prefixOk} onChange={(e) => setPrefixOk(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#3cf0aa]" /><span>Yes, this number is on {network.name}</span></label><button type="button" className="mt-2 text-[12px] font-semibold text-primary-glow underline" onClick={() => { setBundle(null); setStep("network"); }}>Choose a different network</button></div>}{mtnCheck && (STATUS_COPY[mtnCheck.status].tone === "ok" || STATUS_COPY[mtnCheck.status].tone === "wait") && <p className={`mt-2 flex items-start gap-1.5 text-[12px] leading-5 ${STATUS_COPY[mtnCheck.status].tone === "ok" ? "text-primary-glow" : "text-amber"}`}>{STATUS_COPY[mtnCheck.status].tone === "ok" ? <Check size={14} className="mt-0.5 shrink-0" /> : <Clock size={14} className="mt-0.5 shrink-0" />}<span><b>{STATUS_COPY[mtnCheck.status].title}.</b> {STATUS_COPY[mtnCheck.status].text}</span></p>}</div>{!isAuthenticated && <div><label htmlFor="buydata-email" className="text-[13px] font-semibold text-foreground">Your email <span className="font-normal text-faint-foreground">(optional, for a receipt)</span></label><input id="buydata-email" className="onyx-field mt-2" inputMode="email" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} /></div>}<div className="flex items-center justify-between rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3.5"><div><p className="text-[13.5px] font-semibold">{network.name} · {bundle.size}</p><p className="text-[12px] text-faint-foreground">{validityLabel(bundle.validity)}</p></div><span className="font-display text-[16px] font-semibold">{formatGHS(bundle.price)}</span></div><ImportantNotice compact network={network.id} /></div><FlowFooter><button type="button" className="onyx-btn-primary w-full disabled:opacity-40" disabled={!phoneValid || (prefixMismatch && !prefixOk) || (!isAuthenticated && !emailValid)} onClick={() => void continueFromPhone()}>Continue</button></FlowFooter></>}

    {step === "recovery" && unpaidReference && <><FlowHeader title="Your unpaid order" onClose={onClose} /><div className="px-5 pb-6"><UnpaidOrderActions key={unpaidReference} reference={unpaidReference} initialEmail={guestEmail} changeBundle onCancelled={chooseAfterCancellation} onUnavailable={() => { setUnpaidReference(null); setActiveOrder(null); setStep(network && bundle ? "phone" : "network"); }} onContinue={isAuthenticated ? () => { void orderPaymentAction<PreparedOrderSummary>("lookup", unpaidReference).then((result) => { if (result.data?.data) { setActiveOrder(pendingToActive(result.data.data)); setUnpaidReference(null); setPaymentMethod("paystack"); setStep("review"); } else toast.error(result.error ?? "Could not load this order. Please try again."); }); } : undefined} /></div></>}

    {step === "review" && (activeOrder || (network && bundle)) && <><FlowHeader title="Review & pay" onBack={() => setStep(activeOrder ? "pending" : "phone")} onClose={onClose} /><div className="space-y-4 px-5 pb-2 pt-5"><div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-1.5">{reviewRows.map((r, i) => <div key={r.label} className={`flex items-center justify-between gap-4 px-3.5 py-3 ${i ? "border-t border-white/[0.05]" : ""}`}><span className="text-[12.5px] text-faint-foreground">{r.label}</span><span className="text-right text-[13.5px] font-semibold">{r.value}</span></div>)}{activeOrder && <div className="flex items-center justify-between gap-4 border-t border-white/[0.05] px-3.5 py-3"><span className="text-[12.5px] text-faint-foreground">Order ID</span><button type="button" onClick={() => { void navigator.clipboard.writeText(activeOrder.orderReference); toast.success("Order ID copied"); }} className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-primary-glow">{activeOrder.orderReference}<Copy size={14} /></button></div>}{fee > 0 && <div className="flex items-center justify-between gap-4 border-t border-white/[0.05] px-3.5 py-2.5"><span className="text-[12.5px] text-faint-foreground">Data</span><span className="text-[13.5px] font-semibold">{formatGHS(price)}</span></div>}{fee > 0 && <div className="flex items-center justify-between gap-4 px-3.5 py-2.5"><span className="text-[12.5px] text-faint-foreground">Fee</span><span className="text-[13.5px] font-semibold">{formatGHS(fee)}</span></div>}<div className="flex items-center justify-between border-t border-white/[0.08] px-3.5 py-3.5"><span className="text-[13px] font-semibold">{fee > 0 ? "Total" : "Amount"}</span><span className="font-display text-[18px] font-semibold">{formatGHS(payTotal)}</span></div></div>
      {activeOrder?.status === "awaiting_payment" && <Button variant="soft" className="w-full" onClick={() => { setUnpaidReference(activeOrder.orderReference); setStep("recovery"); }}><ListChecks />Cancel & change bundle</Button>}
      <DeliveryProgress compact />
      {activeOrder && <div className="flex items-center gap-2 rounded-xl border border-primary-glow/15 bg-primary/[0.06] px-3 py-2.5 text-xs text-muted-foreground"><Clock3 size={15} className="text-primary-glow" />{expiryLabel(activeOrder.expiresAt)}</div>}
      {isAuthenticated ? <div className="yg-payopts" role="radiogroup" aria-label="How to pay">
        <PayOption on={paymentMethod === "wallet"} onPick={() => setPaymentMethod("wallet")} icon={<WalletCards size={18} />} title={inStore ? "Wallet" : "DataYego Wallet"} note={`${formatGHS(balance)} available`} />
        <PayOption on={paymentMethod === "paystack"} onPick={() => setPaymentMethod("paystack")} icon={<CreditCard size={18} />} title="Mobile Money or card" note="MTN MoMo, Telecel Cash, AT Money or a bank card" />
      </div> : null}
    </div><FlowFooter>{unpaidReference ? <p className="text-center text-sm text-muted-foreground">Resolve the unpaid order above first.</p> : !isAuthenticated ? <button type="button" className="onyx-btn-primary w-full" onClick={() => void startGuestPaystack()}>Pay {formatGHS(payTotal)} with MoMo or card</button> : paymentMethod === "wallet" && !canPay ? <button type="button" className="onyx-btn-primary w-full" onClick={onAddMoney}>Add money</button> : <button type="button" className="onyx-btn-primary w-full" onClick={() => void runOrderAction(paymentMethod === "wallet" ? "pay_wallet" : "pay_paystack")}>Pay {formatGHS(payTotal)} with {paymentMethod === "wallet" ? "wallet" : "MoMo or card"}</button>}</FlowFooter></>}

    {step === "pending" && <><FlowHeader title="Pending orders" subtitle="Continue, track or cancel" onBack={() => setStep("network")} onClose={onClose} /><div className="space-y-3 px-5 pb-6 pt-4">{pendingOrders.length === 0 ? <div className="py-12 text-center"><ListChecks className="mx-auto text-faint-foreground" /><p className="mt-3 font-semibold">No pending orders</p></div> : pendingOrders.map((order) => <article key={order.id} className={`rounded-2xl border p-4 transition ${highlightOrder === order.order_reference ? "border-primary-glow/50 bg-primary/[0.1] shadow-[0_0_0_3px_rgba(60,240,170,0.08)]" : "border-white/[0.08] bg-white/[0.025]"}`}><div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{order.networks?.name ?? "Network"} · {order.data_products?.name ?? "Data bundle"}</p><p className="mt-1 text-xs text-muted-foreground">{order.recipient_phone} · {formatGHS(Number(order.amount))}</p></div><button type="button" onClick={() => { void navigator.clipboard.writeText(order.order_reference); toast.success("Order ID copied"); }} className="onyx-iconbtn h-9 w-9"><Copy size={15} /></button></div><div className="mt-3 flex items-center justify-between text-xs"><span className="text-primary-glow">{order.payment_status === "succeeded" ? "Payment received" : "Waiting for payment"}</span><span className="text-faint-foreground">{expiryLabel(order.payment_expires_at)}</span></div><p className="mt-2 font-mono text-xs text-muted-foreground">{order.order_reference}</p><div className="mt-4 grid grid-cols-2 gap-2"><button type="button" className="onyx-btn-primary px-3 py-2 text-xs" onClick={() => { setActiveOrder(pendingToActive(order)); setPaymentMethod("wallet"); setStep("review"); }}>{order.payment_status === "succeeded" ? "View progress" : "Continue"}</button>{order.payment_status !== "succeeded" && <button type="button" className="onyx-btn-ghost px-3 py-2 text-xs" onClick={() => { setActiveOrder(pendingToActive(order)); void runOrderAction("cancel", pendingToActive(order)); }}>Cancel order</button>}</div></article>)}</div></>}

    {step === "processing" && <ProcessingView label="Please wait" />}
    {step === "success" && <SuccessView title="Payment received" message="The order is now moving through delivery. You can track it with the Order ID." rows={[{ label: "Order ID", value: receiptRef ?? activeOrder?.orderReference ?? "—" }, { label: "Recipient", value: activeOrder?.recipientPhone ?? digits }, { label: "Amount", value: formatGHS(price) }]} primaryLabel="Done" onPrimary={onClose} secondaryLabel="Copy Order ID" onSecondary={() => { const ref = receiptRef ?? activeOrder?.orderReference; if (ref) void navigator.clipboard.writeText(ref); }} />}
  </Modal>;
}
