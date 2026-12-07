import { supabase } from "@/integrations/supabase/client";
import { Code2, GraduationCap, PackagePlus, UserPlus, MailCheck, Handshake, Route, BadgePercent, Network, Globe, BookOpen, Bot, CreditCard, Gift, PhoneForwarded, Megaphone, Rocket, UserCheck, ClipboardList, Contact, FileText, Gauge, Inbox, LifeBuoy, Landmark, MessageSquareWarning, Package, ShieldCheck, Star, Store, Tags, TrendingUp, Users, WalletCards, type LucideIcon, Activity, MessageCircleQuestion, Settings2, MessageSquareText, Send, History } from "lucide-react";

/** One admin page. `keywords` are what "Find a page" matches on besides the label. */
export interface AdminPage {
  id: string;
  label: string;
  to: string;
  icon: LucideIcon;
  keywords?: string[];
  end?: boolean;
}

export interface AdminGroup {
  id: string;
  label: string;
  icon: LucideIcon;
  pages: AdminPage[];
}

export const ADMIN_GROUPS: AdminGroup[] = [
  { id: "overview", label: "Overview", icon: Gauge, pages: [
    { id: "overview", label: "Overview", to: "/admin", icon: Gauge, end: true, keywords: ["home", "dashboard", "today"] },
  ] },
  { id: "operations", label: "Operations", icon: ClipboardList, pages: [
    { id: "orders", label: "Orders", to: "/admin/orders", icon: ClipboardList, keywords: ["order", "refund", "retry", "failed", "delivered", "processing", "verification", "mtn"] },
    { id: "reviews", label: "Review queue", to: "/admin/reviews", icon: ShieldCheck, keywords: ["needs review", "failed", "stuck"] },
    { id: "disputes", label: "Disputes", to: "/admin/disputes", icon: MessageSquareWarning, keywords: ["complaint", "chargeback"] },
    { id: "status", label: "Status", to: "/admin/status", icon: Activity, keywords: ["delay", "slow", "apology", "processing", "outage"] },
    { id: "maintenance", label: "Maintenance", to: "/admin/maintenance", icon: Settings2, keywords: ["maintenance", "pause", "site", "read only", "notice"] },
  ] },
  { id: "money", label: "Money", icon: Landmark, pages: [
    { id: "finance", label: "Finance", to: "/admin/finance", icon: TrendingUp, keywords: ["money put in", "top-ups", "funding", "revenue", "profit", "margin", "sales", "reconciliation"] },
    { id: "wallet", label: "Wallet activity", to: "/admin/wallet", icon: WalletCards, keywords: ["deposit", "top up", "balance"] },
    { id: "partners", label: "Partners", to: "/admin/partners", icon: Handshake, keywords: ["partner", "influencer", "affiliate", "commission", "earnings"] },
    { id: "referrals", label: "Referrals", to: "/admin/referrals", icon: Gift, keywords: ["referral", "invite", "reward", "friend", "flagged"] },
    { id: "suppliers", label: "Suppliers", to: "/admin/suppliers", icon: Store, keywords: ["datamart", "databundleshub", "dbh", "float", "supplier balance"] },
    { id: "domains", label: "Domains", to: "/admin/domains", icon: Globe, keywords: ["domain", "register", "cname", "agent domain", ".com", ".shop"] },
  ] },
  { id: "catalog", label: "Catalog", icon: Package, pages: [
    { id: "pricing", label: "Data pricing", to: "/admin/sales/pricing", icon: Tags, keywords: ["price", "bundle", "product", "gb"] },
  ] },
  // DY Services: everything sold besides data. Its own group, one page per job.
  { id: "dy-services", label: "DY Services", icon: GraduationCap, pages: [
    { id: "services", label: "Overview", to: "/admin/services", icon: GraduationCap, end: true, keywords: ["dy services", "services", "sales today", "stock", "prices", "show for sale"] },
    { id: "service-checkers", label: "Result checkers", to: "/admin/services/checkers", icon: PackagePlus, keywords: ["checker", "wassce", "bece", "pin", "stock", "add stock", "result", "voucher"] },
    { id: "service-afa", label: "AFA registrations", to: "/admin/services/afa", icon: UserPlus, keywords: ["afa", "mtn afa", "registration", "ghana card", "otessdata", "register"] },
    { id: "service-orders", label: "Orders & refunds", to: "/admin/services/orders", icon: ClipboardList, keywords: ["service order", "sv-", "checker order", "refund", "services refund"] },
    { id: "service-sms", label: "Text messages", to: "/admin/services/sms", icon: MessageSquareText, keywords: ["services sms", "dyservice", "sender", "text", "pin by sms"] },
  ] },
  { id: "users", label: "Users", icon: Users, pages: [
    { id: "users", label: "All users", to: "/admin/users", icon: Users, keywords: ["customer", "account", "admin", "email"] },
  ] },
  { id: "agents", label: "Agents", icon: Store, pages: [
    { id: "agents", label: "Overview", to: "/admin/agents", icon: Store, keywords: ["agent", "agents"] },
    { id: "agent-applications", label: "Applications", to: "/admin/agents/applications", icon: UserCheck, keywords: ["apply", "approve", "decline", "application"] },
    { id: "agent-list", label: "All agents", to: "/admin/agents/list", icon: Users, keywords: ["store", "slug", "active", "paused"] },
    { id: "agent-subscriptions", label: "Subscriptions", to: "/admin/agents/subscriptions", icon: CreditCard, keywords: ["subscription", "paid until", "expiring", "renewal", "monthly"] },
    { id: "agent-payouts", label: "Payments", to: "/admin/agents/payouts", icon: WalletCards, keywords: ["payout", "payment", "withdraw", "momo", "earnings", "pay agent"] },
    { id: "agent-plan", label: "Plan & promos", to: "/admin/agents/plan", icon: BadgePercent, keywords: ["promo", "discount", "fee", "price", "plan"] },
    { id: "agent-launch", label: "Launch", to: "/admin/agents/launch", icon: Rocket, keywords: ["launch", "switch", "go live", "email test"] },
  ] },
  { id: "sub-agents", label: "Sub-agents", icon: Network, pages: [
    { id: "sub-agents", label: "Overview", to: "/admin/sub-agents", icon: Network, keywords: ["sub agent", "sub-agents", "network", "parent", "programme", "recruit"] },
    { id: "sub-agent-performance", label: "Performance", to: "/admin/sub-agents/performance", icon: TrendingUp, keywords: ["sub agent sales", "performance", "top sub-agents", "earnings"] },
    { id: "sub-agent-parents", label: "Parents", to: "/admin/sub-agents/parents", icon: Store, keywords: ["parent agent", "programme", "pause", "network fee"] },
    { id: "sub-agent-list", label: "All sub-agents", to: "/admin/sub-agents/list", icon: Users, keywords: ["sub agent", "move", "detach", "suspend", "grant months"] },
    { id: "sub-agent-applications", label: "Applications", to: "/admin/sub-agents/applications", icon: UserCheck, keywords: ["join", "apply", "network application"] },
    { id: "sub-agent-settings", label: "Settings", to: "/admin/sub-agents/settings", icon: Settings2, keywords: ["switch", "enable", "allow list", "coming soon"] },
  ] },
  // The reseller API (21 Nov 2026): websites and apps buying through api.datayego.com.
  { id: "api", label: "API", icon: Code2, pages: [
    { id: "api-customers", label: "API customers", to: "/admin/api", icon: Code2, end: true, keywords: ["api", "developer", "reseller", "website", "app", "key", "approve", "application", "seller"] },
    { id: "api-prices", label: "API prices & switch", to: "/admin/api/prices", icon: Tags, keywords: ["api", "api price", "reseller price", "switch", "off", "on"] },
  ] },
  { id: "promotions", label: "Promotions", icon: BadgePercent, pages: [
    { id: "promotions", label: "Overview & conversions", to: "/admin/promotions", icon: TrendingUp, keywords: ["promotions", "tiktok", "first purchase", "conversion", "buyers", "signups"] },
    { id: "promotion-adverts", label: "Adverts", to: "/admin/promotions/adverts", icon: Megaphone, keywords: ["advert", "adverts", "ads", "telegram", "meta", "facebook", "channel", "link", "which advert", "results", "cost", "paid"] },
    { id: "promotion-tracking", label: "Full tracking", to: "/admin/promotions/tracking", icon: Route, keywords: ["promotion", "tracking", "ads", "meta", "facebook", "tiktok", "visitors", "funnel", "promo link", "analytics"] },
    { id: "promotion-pricing", label: "Bundle prices", to: "/admin/promotions/pricing", icon: Tags, keywords: ["promotion", "offers", "discount", "bundle", "price"] },
    { id: "promotion-settings", label: "Settings", to: "/admin/promotions/settings", icon: Settings2, keywords: ["promotion", "active", "title", "message"] },
    { id: "promotion-sources", label: "Sources & campaigns", to: "/admin/promotions/sources", icon: Globe, keywords: ["promotion", "traffic", "tiktok", "facebook", "campaign"] },
    { id: "promotion-daily", label: "Daily results", to: "/admin/promotions/daily", icon: History, keywords: ["promotion", "daily", "report"] },
    { id: "promotion-bundles", label: "Bundle results", to: "/admin/promotions/bundles", icon: Package, keywords: ["promotion", "sales", "bundle", "results"] },
    { id: "promotion-links", label: "Ad links", to: "/admin/promotions/links", icon: Megaphone, keywords: ["promotion", "social", "url", "link", "ad"] },
  ] },
  { id: "announcements", label: "Announcements", icon: Megaphone, pages: [
    { id: "announcements", label: "Announcements", to: "/admin/announcements", icon: Megaphone, keywords: ["notification", "announce", "update", "notice", "bell", "broadcast"] },
    { id: "follow-ups", label: "Follow-ups", to: "/admin/follow-ups", icon: MailCheck, keywords: ["campaign", "reminder", "email", "never bought", "win back", "inactive", "nudge", "automatic"] },
    { id: "giveaways", label: "Giveaways", to: "/admin/giveaways", icon: Gift, keywords: ["giveaway", "campaign", "promo", "free", "discount"] },
    { id: "help", label: "Help Center", to: "/admin/help", icon: LifeBuoy, keywords: ["help", "article", "faq", "docs", "guide", "agents"] },
  ] },
  { id: "mtn-verification", label: "MTN verification", icon: ShieldCheck, pages: [
    { id: "mtn-queue", label: "Queue", to: "/admin/mtn-verification", icon: ShieldCheck, end: true, keywords: ["mtn", "verification", "approved", "hold", "check", "send", "dbh"] },
    { id: "mtn-sent", label: "Sent", to: "/admin/mtn-verification/sent", icon: Send, keywords: ["mtn", "verification", "sent", "delivered"] },
    { id: "submitted-numbers", label: "Submitted numbers", to: "/admin/orders/submitted-numbers", icon: PhoneForwarded, keywords: ["mtn", "verification", "submitted", "beneficiary", "check"] },
    { id: "mtn-history", label: "History", to: "/admin/mtn-verification/history", icon: History, keywords: ["mtn", "verification", "history", "checks", "report"] },
  ] },
  { id: "sms", label: "SMS", icon: MessageSquareText, pages: [
    { id: "sms", label: "Overview", to: "/admin/sms", icon: MessageSquareText, end: true, keywords: ["sms", "text", "vynfy", "credits", "switch"] },
    { id: "sms-messages", label: "Messages", to: "/admin/sms/messages", icon: Inbox, keywords: ["sms", "delivered", "failed", "re-queue", "phone"] },
    { id: "sms-templates", label: "Templates", to: "/admin/sms/templates", icon: FileText, keywords: ["sms", "wording", "text", "template", "preview"] },
    { id: "sms-bulk", label: "Bulk texts", to: "/admin/sms/bulk", icon: Send, keywords: ["bulk", "mass", "broadcast", "text everyone", "customers", "campaign", "sms all"] },
    { id: "sms-settings", label: "Settings", to: "/admin/sms/settings", icon: Settings2, keywords: ["sms", "sender", "test number", "switch", "store"] },
  ] },
  { id: "support", label: "Support", icon: LifeBuoy, pages: [
    { id: "support-inbox", label: "Support inbox", to: "/admin/support-inbox", icon: Inbox, keywords: ["message", "ticket", "whatsapp", "website", "site assistant"] },
    { id: "agent-assistant", label: "Agent assistant", to: "/admin/agent-assistant", icon: MessageCircleQuestion, keywords: ["agents", "store assistant", "dashboard", "questions"] },
    { id: "storefront-chats", label: "Storefront chats", to: "/admin/storefront-chats", icon: Store, keywords: ["store", "chat assistant", "customers", "agent store", "storefront"] },
    { id: "ai-support", label: "AI assistant", to: "/admin/ai-support", icon: Bot, keywords: ["chatbot", "assistant"] },
    { id: "ai-knowledge", label: "Knowledge base", to: "/admin/ai-knowledge", icon: BookOpen, keywords: ["faq", "articles", "help"] },
  ] },
  { id: "site", label: "Site", icon: FileText, pages: [
    { id: "contact", label: "Contact information", to: "/admin/contacts/information", icon: Contact, keywords: ["phone", "email", "address", "whatsapp"] },
    { id: "legal", label: "Legal documents", to: "/admin/legal", icon: FileText, keywords: ["terms", "privacy", "policy"] },
  ] },
];

export const ADMIN_PAGES: AdminPage[] = ADMIN_GROUPS.flatMap((g) => g.pages);

export function pageForPath(pathname: string): AdminPage | undefined {
  if (pathname === "/admin" || pathname === "/admin/") return ADMIN_PAGES[0];
  // A group's first page (marked `end`) is that exact address; its other pages are found by the longest match.
  const exact = ADMIN_PAGES.find((p) => p.end && pathname.replace(/\/$/, "") === p.to);
  if (exact) return exact;
  return ADMIN_PAGES.filter((p) => !p.end).sort((a, b) => b.to.length - a.to.length).find((p) => pathname.startsWith(p.to));
}

export function groupForPath(pathname: string): AdminGroup | undefined {
  const page = pageForPath(pathname);
  return page ? ADMIN_GROUPS.find((g) => g.pages.some((p) => p.id === page.id)) : undefined;
}

export function searchPages(query: string): AdminPage[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  return ADMIN_PAGES
    .map((page) => {
      const hay = [page.label, ...(page.keywords ?? [])].join(" ").toLowerCase();
      const score = words.reduce((n, w) => n + (page.label.toLowerCase().startsWith(w) ? 3 : hay.includes(w) ? 1 : -10), 0);
      return { page, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.page);
}

/* ── Pinned + recent, per admin ───────────────────────────────────────────
   Kept in localStorage so the sidebar draws instantly, and mirrored to
   phase1.admin_prefs so they follow the admin onto any device. */

const PIN_KEY = (userId: string) => `yg-admin-pins:${userId}`;
const RECENT_KEY = (userId: string) => `yg-admin-recent:${userId}`;
export const MAX_RECENT = 3;

function read(key: string): string[] {
  try { const raw = localStorage.getItem(key); const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function write(key: string, ids: string[]) { try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* storage may be unavailable */ } }

export function readPins(userId: string) { return read(PIN_KEY(userId)); }
export function togglePin(userId: string, pageId: string): string[] {
  const current = readPins(userId);
  const next = current.includes(pageId) ? current.filter((id) => id !== pageId) : [...current, pageId];
  write(PIN_KEY(userId), next);
  void savePrefs(userId, { pins: next });
  return next;
}
export function readRecent(userId: string) { return read(RECENT_KEY(userId)); }
export function pushRecent(userId: string, pageId: string): string[] {
  if (pageId === "overview") return readRecent(userId); // the home page isn't "recent"
  const next = [pageId, ...readRecent(userId).filter((id) => id !== pageId)].slice(0, MAX_RECENT);
  write(RECENT_KEY(userId), next);
  void savePrefs(userId, { recents: next });
  return next;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prefsTable = () => (supabase as unknown as { schema: (s: string) => { from: (t: string) => any } }).schema("phase1").from("admin_prefs");
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: { pins?: string[]; recents?: string[] } = {};
async function savePrefs(userId: string, patch: { pins?: string[]; recents?: string[] }) {
  if (!userId) return;
  pending = { ...pending, ...patch };
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    // Always send both lists so a recents update never wipes the pins (or vice versa).
    const body = { user_id: userId, pins: readPins(userId), recents: readRecent(userId), ...pending, updated_at: new Date().toISOString() }; pending = {};
    try { await prefsTable().upsert(body, { onConflict: "user_id" }); } catch { /* local copy still works */ }
  }, 600);
}
/** Pull the account's saved pins/recents; local copy is replaced if the server has anything. */
export async function syncPrefsFromAccount(userId: string): Promise<{ pins: string[]; recents: string[] } | null> {
  if (!userId) return null;
  try {
    const { data } = await prefsTable().select("pins, recents").eq("user_id", userId).maybeSingle();
    if (!data) return null;
    const serverPins = Array.isArray(data.pins) ? data.pins.filter((x: unknown) => typeof x === "string") : [];
    const serverRecents = Array.isArray(data.recents) ? data.recents.filter((x: unknown) => typeof x === "string") : [];
    // The fuller list wins: an empty server list never erases what this device has.
    const pins = serverPins.length ? serverPins : readPins(userId);
    const recents = serverRecents.length ? serverRecents : readRecent(userId);
    write(PIN_KEY(userId), pins); write(RECENT_KEY(userId), recents);
    if (!serverPins.length && pins.length) void savePrefs(userId, { pins });
    return { pins, recents };
  } catch { return null; }
}

export const PinIcon = Star;
