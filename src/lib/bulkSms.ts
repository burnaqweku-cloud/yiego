import { adminDatabase } from "@/lib/admin-data";

/* Admin → SMS → Bulk texts (6 Dec 2026, owner: "once I run it, I can leave my admin panel, I can see the status").
   The database does the sending: phase1.admin_bulk_sms_start snapshots the audience, and phase1.bulk_sms_drip (a
   timer every 5 seconds while a send is on) puts one number at a time into the usual text queue, one gap apart, only
   inside the sending hours (Ghana time). This file holds the calls and the pure rules the page shows. textProblem must
   match phase1.bulk_sms_text_problem, which refuses the same texts on the server. */

export const ONE_TEXT = 160;

export type BulkStatus = "running" | "paused" | "stopped" | "done";
export type NumberState = "waiting" | "sending" | "sent" | "delivered" | "not_delivered" | "failed" | "skipped" | "stopped";

export interface BulkSend {
  id: string; message: string; sender: string; audience: Audience; filters?: BulkFilters; gap_seconds: number; from_hour: number; to_hour: number;
  status: BulkStatus; pause_reason?: string | null; total: number; next_at: string; created_at: string; updated_at: string; finished_at: string | null;
  /** Numbers per request: 1 = one text at a time (older sends), 50 or 100 = a group every gap_seconds. Halves by itself if delivery drops. */
  batch_size?: number; slowed_at?: string | null;
  counts: Partial<Record<NumberState, number>>; hour_now: number;
}
export interface BulkSetup { senders: string[]; credits?: { remaining: number | null; updated_at: string | null } | null; audiences: { id: Audience; count: number; counts?: Partial<Record<AgentStatus, number>> }[] }
export interface BulkNumber { phone: string; state: NumberState; queued_at: string | null; sent_at: string | null; skipped: string | null; reason: string | null }

/* ── Who gets it ─────────────────────────────────────────────────────────────────────────────────────────────── */

export type Audience = "own_customers" | "agents";
export type AgentStatus = "active" | "lapsed" | "awaiting_payment";
/** What phase1.bulk_sms_clean_filters accepts. Customers: all but agent_status. Agents: agent_status and skip_texted_days. */
export interface BulkFilters {
  min_orders?: number; max_orders?: number; last_within_days?: number; last_before_days?: number; first_since?: string;
  networks?: string[]; min_spent?: number; who?: "account" | "guest"; skip_texted_days?: number; agent_status?: AgentStatus;
  /** Customers only: who gets it first. The server fills in "most_orders" when it is missing. */
  order_by?: OrderBy;
}
export interface BulkPerson { phone: string; orders: number | null; spent: number | null; first_at: string | null; last_at: string | null; networks: string[] | null; account: boolean; agent_status: AgentStatus | null }

export const AUDIENCE_LABEL: Record<Audience, string> = { own_customers: "Our own customers", agents: "Agents" };
export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = { active: "Plan running", lapsed: "Plan ran out", awaiting_payment: "Approved, never paid" };
/** Who gets the text first (customers). Most orders: most orders, then most spent, then most recent. */
export type OrderBy = "most_orders" | "recent";
export const ORDER_LABEL: Record<OrderBy, string> = { most_orders: "Most orders first", recent: "Most recent first" };
export const NETWORKS = [{ id: "mtn", label: "MTN" }, { id: "telecel", label: "Telecel" }, { id: "airteltigo", label: "AirtelTigo" }] as const;

/** The filter controls on the page, as typed. */
export type TimesChoice = "any" | "once" | "2plus" | "5plus" | "custom";
export type LastChoice = "any" | "within" | "before";
export interface FilterForm {
  times: TimesChoice; minOrders: string; maxOrders: string; last: LastChoice; days: string; since: string;
  networks: string[]; minSpent: string; who: "any" | "account" | "guest"; skipDays: string; agentStatus: AgentStatus; orderBy: OrderBy;
}
export const EMPTY_FORM: FilterForm = { times: "any", minOrders: "", maxOrders: "", last: "any", days: "14", since: "", networks: [], minSpent: "", who: "any", skipDays: "0", agentStatus: "active", orderBy: "most_orders" };

const whole = (v: string) => { const n = Number(v); return v.trim() !== "" && Number.isInteger(n) && n > 0 ? n : undefined; };

/** The form as the filters the server takes; empty or "any" choices are left out. Customers always carry the order. */
export function buildFilters(audience: Audience, f: FilterForm): BulkFilters {
  const out: BulkFilters = {};
  const skip = whole(f.skipDays); if (skip) out.skip_texted_days = skip;
  if (audience === "agents") return { ...out, agent_status: f.agentStatus };
  if (f.times === "once") out.max_orders = 1;
  else if (f.times === "2plus") out.min_orders = 2;
  else if (f.times === "5plus") out.min_orders = 5;
  else if (f.times === "custom") { const a = whole(f.minOrders); const b = whole(f.maxOrders); if (a) out.min_orders = a; if (b) out.max_orders = b; }
  const days = whole(f.days);
  if (days && f.last === "within") out.last_within_days = days;
  if (days && f.last === "before") out.last_before_days = days;
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.since)) out.first_since = f.since;
  if (f.networks.length > 0 && f.networks.length < NETWORKS.length) out.networks = [...f.networks].sort();
  const spent = Number(f.minSpent); if (f.minSpent.trim() !== "" && spent > 0) out.min_spent = Math.round(spent * 100) / 100;
  if (f.who !== "any") out.who = f.who;
  out.order_by = f.orderBy;
  return out;
}

/** True when the form narrows who gets it (the order alone narrows nothing). */
export function hasFilters(f: BulkFilters): boolean {
  return Object.keys(f).some((k) => k !== "agent_status" && k !== "order_by");
}

const dayWord = (n: number) => (n === 1 ? "1 day" : `${n} days`);
const shortDate = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/** The filters in words, one short piece each, for the send card and the confirm box; then who goes first. */
export function filterSummary(audience: Audience, f: BulkFilters = {}): string[] {
  const out: string[] = [];
  if (audience === "agents") out.push(AGENT_STATUS_LABEL[f.agent_status ?? "active"]);
  else {
    if (f.max_orders === 1 && !f.min_orders) out.push("Bought once only");
    else if (f.min_orders && f.max_orders) out.push(f.min_orders === f.max_orders ? `Bought exactly ${f.min_orders} times` : `Bought ${f.min_orders} to ${f.max_orders} times`);
    else if (f.min_orders) out.push(`Bought ${f.min_orders}+ times`);
    else if (f.max_orders) out.push(`Bought at most ${f.max_orders} times`);
    if (f.last_within_days) out.push(`Bought in the last ${dayWord(f.last_within_days)}`);
    if (f.last_before_days) out.push(`Not bought for ${dayWord(f.last_before_days)} or more`);
    if (f.first_since) out.push(`First order since ${shortDate(f.first_since)}`);
    if (f.networks?.length) out.push(`Bought ${f.networks.map((n) => NETWORKS.find((x) => x.id === n)?.label ?? n).join(" or ")}`);
    if (f.min_spent) out.push(`Spent GH₵${f.min_spent}+`);
    if (f.who === "account") out.push("Has an account");
    if (f.who === "guest") out.push("Guests only");
  }
  if (f.skip_texted_days) out.push(`Not texted in the last ${dayWord(f.skip_texted_days)}`);
  if (!out.length) out.push("Everyone");
  if (audience !== "agents" && f.order_by) out.push(ORDER_LABEL[f.order_by] ?? f.order_by);
  return out;
}

/* ── The text ────────────────────────────────────────────────────────────────────────────────────────────────── */

const DROPPED_WORDS = /\b(data|bundles?|airtime|mtn|telecel|vodafone|airteltigo|airtel|tigo|wassce|waec|bece)\b/i;
const SIZES = /(^|[^a-z])(gb|mb)\b/i;

/** Why the networks would not deliver this text (or it would not fit in one), or null when it is fine. Same order and
 *  codes as phase1.bulk_sms_text_problem. "datayego.com" is fine: only the word "data" on its own is dropped. */
export function textProblem(text: string): string | null {
  if (!text.trim()) return "empty";
  if (/[^\x20-\x7E\n]/.test(text)) return "special_characters";
  if (text.length > ONE_TEXT) return "too_long";
  const word = text.match(DROPPED_WORDS);
  if (word) return `word:${word[1].toLowerCase()}`;
  const size = text.match(SIZES);
  if (size) return `word:${size[2].toUpperCase()}`;
  if (/(https?:\/\/|www\.)/i.test(text)) return "word:link";
  if (/results? checker/i.test(text)) return "word:results checker";
  return null;
}

export function problemText(code: string): string {
  if (code === "empty") return "Write the text first.";
  if (code === "special_characters") return "Use plain letters only: no ₵, emoji, curly quotes or accents.";
  if (code === "too_long") return `Too long: one text holds ${ONE_TEXT} characters.`;
  if (code === "word:link") return "Networks drop texts with a web link (https or www). Write datayego.com instead.";
  if (code.startsWith("word:")) return `Networks drop texts with "${code.slice(5)}" in them. Take it out.`;
  return code;
}

/* ── Where a send stands ─────────────────────────────────────────────────────────────────────────────────────── */

export const STATE_LABEL: Record<NumberState, string> = {
  waiting: "Waiting", sending: "Going out", sent: "Sent, no report yet", delivered: "Delivered",
  not_delivered: "Not delivered", failed: "Refused", skipped: "Left out", stopped: "Not sent (stopped)",
};
export const SKIP_LABEL: Record<string, string> = { agent: "Now an agent's number", order_on_its_way: "Has an order on its way", bought_since: "Bought again since the send started", not_in_group_now: "No longer in the group" };

export const count = (s: BulkSend, k: NumberState) => Number(s.counts?.[k] ?? 0);
/** Texts that have left us (sent, delivered or not) or were left out / refused: everything but waiting and going out. */
export function handled(s: BulkSend): number {
  return Math.max(0, s.total - count(s, "waiting") - count(s, "sending") - count(s, "stopped"));
}
export const remaining = (s: BulkSend) => count(s, "waiting") + count(s, "sending");

export function hourLabel(h: number): string {
  const x = ((h % 24) + 24) % 24;
  if (x === 0) return "midnight";
  if (x === 12) return "12pm";
  return x < 12 ? `${x}am` : `${x - 12}pm`;
}
export const inHours = (hour: number, from: number, to: number) => hour >= from && hour < to;

export type Phase = "sending" | "night" | "paused" | "stopped" | "done";
export function phaseOf(s: BulkSend): Phase {
  if (s.status === "running") return inHours(s.hour_now, s.from_hour, s.to_hour) ? "sending" : "night";
  return s.status;
}
export function phaseLabel(s: BulkSend): string {
  const p = phaseOf(s);
  return p === "sending" ? "Sending" : p === "night" ? `Waiting for ${hourLabel(s.from_hour)}` : p === "paused" ? "Paused" : p === "stopped" ? "Stopped" : "Finished";
}

/** When the last of `left` texts goes, `batch` at a time every `gapSeconds`, only between `fromHour` and `toHour`
 *  Ghana time (Ghana is UTC all year). Null when nothing is left. */
export function finishAt(left: number, gapSeconds: number, fromHour: number, toHour: number, now: Date, batch = 1): Date | null {
  if (left <= 0 || toHour <= fromHour) return null;
  left = Math.ceil(left / Math.max(1, batch));
  let t = now.getTime();
  const inWindow = (ms: number) => { const h = new Date(ms).getUTCHours(); return h >= fromHour && h < toHour; };
  const nextOpen = (ms: number) => {
    const d = new Date(ms);
    const open = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), fromHour);
    return open > ms ? open : open + 86_400_000;
  };
  for (let i = 0; i < left; i++) {
    if (!inWindow(t)) t = nextOpen(t);
    if (i < left - 1) t += gapSeconds * 1000;
  }
  return new Date(t);
}

/** "10 hr 8 min", "45 min", "1 hour". */
export function durationText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(min / 60); const m = min % 60;
  if (!h) return `${m} min`;
  if (!m) return h === 1 ? "1 hour" : `${h} hours`;
  return `${h} hr ${m} min`;
}
/** Sending time alone, without the nights: one gap between each request (a request carries `batch` numbers). */
export const sendingTime = (texts: number, gapSeconds: number, batch = 1) => Math.max(0, Math.ceil(texts / Math.max(1, batch)) - 1) * gapSeconds * 1000;

/* ── How fast ─────────────────────────────────────────────────────────────────────────────────────────────────── */

/** The speeds on the page. Vynfy takes a list of numbers in one request and queues them itself, so the fast ones send a
 *  group each minute; one at a time is the old way. The sending hours are fixed (SEND_FROM to SEND_UNTIL, Ghana time):
 *  the page works out when it ends instead of asking. */
export const SPEEDS = [
  { id: "50", batch: 50, gap: 60, label: "50 a minute" },
  { id: "100", batch: 100, gap: 60, label: "100 a minute" },
  { id: "1", batch: 1, gap: 30, label: "One every 30 s" },
] as const;
export type SpeedId = (typeof SPEEDS)[number]["id"];
export const SEND_FROM = 8;
export const SEND_UNTIL = 20;
/** "50 every minute", "one every 30 s". */
export function speedText(batch: number | undefined, gapSeconds: number): string {
  const b = Math.max(1, batch ?? 1);
  const every = gapSeconds === 60 ? "every minute" : gapSeconds % 60 === 0 ? `every ${gapSeconds / 60} min` : `every ${gapSeconds} s`;
  return b === 1 ? `one ${every}` : `${b} ${every}`;
}

/* ── What it costs ────────────────────────────────────────────────────────────────────────────────────────────── */

/** Vynfy charges one credit per text of up to 160 plain characters (the only kind a bulk text can be). */
export const CREDITS_PER_TEXT = 1;
export const creditsFor = (texts: number) => Math.max(0, texts) * CREDITS_PER_TEXT;
/** Credits a send has used: every text Vynfy took (sent, delivered or not delivered later). */
export const creditsUsed = (s: BulkSend) => (count(s, "sent") + count(s, "delivered") + count(s, "not_delivered")) * CREDITS_PER_TEXT;

/** The cost line under the form: enough credits, not enough, or not known. */
export function creditCheck(texts: number, remaining: number | null | undefined): { tone: "good" | "warn" | "muted"; short: number | null } {
  if (remaining == null || !Number.isFinite(remaining)) return { tone: "muted", short: null };
  const need = creditsFor(texts);
  return need > remaining ? { tone: "warn", short: need - remaining } : { tone: "good", short: null };
}

/* ── Calls ───────────────────────────────────────────────────────────────────────────────────────────────────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (f: string, a: Record<string, unknown> = {}) => (adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> }).rpc(f, a);

export function friendlyBulkError(message: string): string {
  if (/master_required/.test(message)) return "Only the owner can do this, signed in with the two-step code.";
  if (/admin_required/.test(message)) return "Admin sign-in with the two-step code is required.";
  if (/one_already_running/.test(message)) return "Another bulk text is still running or paused. Stop it or let it finish first.";
  const p = message.match(/text_problem:(word:[A-Za-z ]+|[a-z_]+)/);
  if (p) return problemText(p[1].trim());
  if (/sender_unknown/.test(message)) return "Pick one of the sender names in the list.";
  if (/filters_invalid/.test(message)) return "One of the filters doesn't make sense. Check the numbers you typed.";
  if (/audience_unknown/.test(message)) return "Pick who gets it.";
  if (/no_numbers/.test(message)) return "Nobody to send to.";
  if (/not_changed/.test(message)) return "It has already changed. Refresh the page.";
  if (/hours_invalid/.test(message)) return "The sending hours don't make sense: the end must be after the start.";
  if (/gap_invalid/.test(message)) return "The gap must be between 10 seconds and 10 minutes.";
  if (/batch_invalid/.test(message)) return "Pick how fast it goes.";
  return message;
}
const fail = (e: { message: string } | null) => { if (e) throw new Error(friendlyBulkError(e.message)); };

export async function loadBulkSetup(): Promise<BulkSetup> { const { data, error } = await rpc("admin_bulk_sms_setup"); fail(error); return data as BulkSetup; }
export async function loadBulkSends(): Promise<BulkSend[]> { const { data, error } = await rpc("admin_bulk_sms_list"); fail(error); return (data ?? []) as BulkSend[]; }
export async function startBulkSend(input: { message: string; sender: string; audience: Audience; filters: BulkFilters; gap: number; fromHour: number; toHour: number; batch: number }): Promise<string> {
  const { data, error } = await rpc("admin_bulk_sms_begin", { p_message: input.message, p_sender: input.sender, p_audience: input.audience, p_filters: input.filters, p_gap: input.gap, p_from_hour: input.fromHour, p_to_hour: input.toHour, p_batch: input.batch });
  fail(error); return String(data);
}
export async function setBulkSend(id: string, action: "pause" | "resume" | "stop"): Promise<void> { const { error } = await rpc("admin_bulk_sms_set", { p_id: id, p_action: action }); fail(error); }
export async function loadBulkNumbers(id: string, state: NumberState | null, limit: number, offset: number): Promise<{ total: number; rows: BulkNumber[] }> {
  const { data, error } = await rpc("admin_bulk_sms_numbers", { p_id: id, p_state: state, p_limit: limit, p_offset: offset });
  fail(error); return { total: Number(data?.total ?? 0), rows: (data?.rows ?? []) as BulkNumber[] };
}
export async function loadBulkPreview(audience: Audience, filters: BulkFilters, limit: number): Promise<{ count: number; rows: BulkPerson[] }> {
  const { data, error } = await rpc("admin_bulk_sms_preview", { p_audience: audience, p_filters: filters, p_limit: limit, p_offset: 0 });
  fail(error); return { count: Number(data?.count ?? 0), rows: (data?.rows ?? []) as BulkPerson[] };
}
