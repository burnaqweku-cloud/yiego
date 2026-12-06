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
  id: string; message: string; sender: string; audience: string; gap_seconds: number; from_hour: number; to_hour: number;
  status: BulkStatus; total: number; next_at: string; created_at: string; updated_at: string; finished_at: string | null;
  counts: Partial<Record<NumberState, number>>; hour_now: number;
}
export interface BulkSetup { senders: string[]; audiences: { id: string; count: number }[] }
export interface BulkNumber { phone: string; state: NumberState; queued_at: string | null; sent_at: string | null; skipped: string | null; reason: string | null }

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
export const SKIP_LABEL: Record<string, string> = { agent: "Now an agent's number", order_on_its_way: "Has an order on its way" };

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

/** When the last of `left` texts goes, one every `gapSeconds`, only between `fromHour` and `toHour` Ghana time
 *  (Ghana is UTC all year). Null when nothing is left. */
export function finishAt(left: number, gapSeconds: number, fromHour: number, toHour: number, now: Date): Date | null {
  if (left <= 0 || toHour <= fromHour) return null;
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
/** Sending time alone, without the nights: texts × gap. */
export const sendingTime = (texts: number, gapSeconds: number) => Math.max(0, texts - 1) * gapSeconds * 1000;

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
  if (/no_numbers/.test(message)) return "Nobody to send to.";
  if (/not_changed/.test(message)) return "It has already changed. Refresh the page.";
  if (/hours_invalid/.test(message)) return "The sending hours don't make sense: the end must be after the start.";
  if (/gap_invalid/.test(message)) return "The gap must be between 10 seconds and 10 minutes.";
  return message;
}
const fail = (e: { message: string } | null) => { if (e) throw new Error(friendlyBulkError(e.message)); };

export async function loadBulkSetup(): Promise<BulkSetup> { const { data, error } = await rpc("admin_bulk_sms_setup"); fail(error); return data as BulkSetup; }
export async function loadBulkSends(): Promise<BulkSend[]> { const { data, error } = await rpc("admin_bulk_sms_list"); fail(error); return (data ?? []) as BulkSend[]; }
export async function startBulkSend(input: { message: string; sender: string; audience: string; gap: number; fromHour: number; toHour: number }): Promise<string> {
  const { data, error } = await rpc("admin_bulk_sms_start", { p_message: input.message, p_sender: input.sender, p_audience: input.audience, p_gap: input.gap, p_from_hour: input.fromHour, p_to_hour: input.toHour });
  fail(error); return String(data);
}
export async function setBulkSend(id: string, action: "pause" | "resume" | "stop"): Promise<void> { const { error } = await rpc("admin_bulk_sms_set", { p_id: id, p_action: action }); fail(error); }
export async function loadBulkNumbers(id: string, state: NumberState | null, limit: number, offset: number): Promise<{ total: number; rows: BulkNumber[] }> {
  const { data, error } = await rpc("admin_bulk_sms_numbers", { p_id: id, p_state: state, p_limit: limit, p_offset: offset });
  fail(error); return { total: Number(data?.total ?? 0), rows: (data?.rows ?? []) as BulkNumber[] };
}
