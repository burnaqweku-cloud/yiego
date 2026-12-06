import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Clock, MessageSquareText, Pause, Play, RefreshCw, Send, Square, TriangleAlert, Users } from "lucide-react";
import { toast } from "sonner";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { Panel, Pill, Segmented, Stat, StatGrid, inputCls, type Tone } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-data";
import { cn } from "@/lib/utils";
import {
  ONE_TEXT, SKIP_LABEL, STATE_LABEL, count, durationText, finishAt, handled, hourLabel, loadBulkNumbers, loadBulkSends, loadBulkSetup,
  phaseLabel, phaseOf, problemText, remaining, sendingTime, setBulkSend, startBulkSend, textProblem,
  type BulkNumber, type BulkSend, type BulkSetup, type NumberState,
} from "@/lib/bulkSms";

/* Admin → SMS → Bulk texts (6 Dec 2026). One text to many people, one number at a time. The database sends them
   (lib/bulkSms explains how), so the page can be closed; it only shows where each send stands. */

const DEFAULT_TEXT = "Good news! Fast delivery is back. Your orders now arrive in minutes again. Buy now at datayego.com";
const AUDIENCE_NOTE = "Everyone who has had an order delivered on datayego.com, texted on their own number. Never agents, store customers, admins, or anyone with an order still on its way.";
const HOURS = Array.from({ length: 25 }, (_, h) => h);
const selectCls = "h-9 w-full rounded-lg border border-white/[0.1] bg-white/[0.03] px-2 text-[13px] text-foreground focus:border-primary/50 focus:outline-none";

const phaseTone = (s: BulkSend): Tone => { const p = phaseOf(s); return p === "sending" ? "good" : p === "night" || p === "paused" ? "warn" : p === "stopped" ? "bad" : "muted"; };
const stateTone = (s: NumberState): Tone => s === "delivered" ? "good" : s === "not_delivered" || s === "failed" ? "bad" : s === "sending" || s === "sent" ? "warn" : "muted";

export default function AdminSmsBulk() {
  const [setup, setSetup] = useState<BulkSetup | null>(null);
  const [sends, setSends] = useState<BulkSend[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setSends(await loadBulkSends()); } catch (e) { toast.error((e as Error).message); setSends((s) => s ?? []); }
  }, []);
  useEffect(() => {
    loadBulkSetup().then(setSetup, (e) => toast.error((e as Error).message));
    void load();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
    return () => window.clearInterval(t);
  }, [load]);

  const active = sends?.find((s) => s.status === "running" || s.status === "paused") ?? null;

  const act = async (s: BulkSend, action: "pause" | "resume" | "stop") => {
    if (action === "stop" && !window.confirm(`Stop this bulk text for good? ${remaining(s).toLocaleString()} numbers still waiting will not get it. It can't be started again.`)) return;
    setBusy(s.id);
    try { await setBulkSend(s.id, action); toast.success(action === "pause" ? "Paused. Nothing more goes out until you resume." : action === "resume" ? "Resumed." : "Stopped."); await load(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(null); }
  };

  return (
    <div className="space-y-5">
      <AdminPageHeader title="Bulk texts" description="One text to many people, one at a time. The server sends them, so you can close this page and come back." action={
        <button type="button" onClick={() => void load()} className="rounded-lg border border-white/[0.1] p-1.5 text-muted-foreground hover:text-foreground" aria-label="Refresh"><RefreshCw size={14} /></button>
      } />

      {sends === null ? <p className="py-6 text-center text-[12px] text-faint-foreground">Loading…</p> : (
        <>
          {active && <SendCard send={active} busy={busy === active.id} onAct={act} open />}
          <NewSend setup={setup} blocked={Boolean(active)} onStarted={load} />
          {sends.filter((s) => s.id !== active?.id).length > 0 && (
            <div className="space-y-3">
              <h2 className="text-[13.5px] font-semibold text-foreground">Earlier bulk texts</h2>
              {sends.filter((s) => s.id !== active?.id).map((s) => <SendCard key={s.id} send={s} busy={busy === s.id} onAct={act} />)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function NewSend({ setup, blocked, onStarted }: { setup: BulkSetup | null; blocked: boolean; onStarted: () => Promise<void> }) {
  const [text, setText] = useState(DEFAULT_TEXT);
  const [sender, setSender] = useState("Dyverify");
  const [gap, setGap] = useState("30");
  const [fromHour, setFromHour] = useState(8);
  const [toHour, setToHour] = useState(20);
  const [starting, setStarting] = useState(false);

  const audience = setup?.audiences.find((a) => a.id === "own_customers");
  const people = audience?.count ?? 0;
  const problem = textProblem(text);
  const gapSeconds = Number(gap);
  const ends = useMemo(() => finishAt(people, gapSeconds, fromHour, toHour, new Date()), [people, gapSeconds, fromHour, toHour]);
  const hoursOk = toHour > fromHour;
  const canStart = !blocked && !starting && !problem && hoursOk && people > 0 && Boolean(setup?.senders.includes(sender));

  const start = async () => {
    if (!canStart) return;
    if (!window.confirm(`Send this text to ${people.toLocaleString()} numbers, one every ${gapSeconds} seconds, ${hourLabel(fromHour)} to ${hourLabel(toHour)} Ghana time?\n\n"${text.trim()}"\n\nA text that has gone can't be taken back.`)) return;
    setStarting(true);
    try { await startBulkSend({ message: text.trim(), sender, audience: "own_customers", gap: gapSeconds, fromHour, toHour }); toast.success("Started. You can close this page: the server keeps sending."); await onStarted(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setStarting(false); }
  };

  return (
    <Panel title="New bulk text" icon={MessageSquareText}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted-foreground">The text</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={400}
              className="w-full rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-2 text-[13.5px] leading-5 text-foreground placeholder:text-faint-foreground focus:border-primary/50 focus:outline-none" />
          </label>
          <p className={cn("text-[11.5px] tabular-nums", text.length > ONE_TEXT ? "text-danger" : "text-faint-foreground")}>{text.length} / {ONE_TEXT} characters · one text</p>
          {problem
            ? <p className="flex items-start gap-1.5 text-[12px] text-danger"><TriangleAlert size={13} className="mt-0.5 shrink-0" />{problemText(problem)}</p>
            : <p className="flex items-start gap-1.5 text-[12px] text-success"><CheckCircle2 size={13} className="mt-0.5 shrink-0" />No words the networks drop. Fits in one text.</p>}
          <p className="text-[11px] leading-4 text-faint-foreground">Networks drop texts with data, bundle, airtime, network names, sizes like 2GB, web links or exam names. datayego.com is fine.</p>
        </div>

        <div className="space-y-3">
          <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-foreground"><Users size={13} className="text-primary-glow" />Our own customers</p>
            <p className="mt-0.5 text-[19px] font-semibold tabular-nums text-foreground">{setup ? people.toLocaleString() : "—"} <span className="text-[12px] font-normal text-muted-foreground">numbers</span></p>
            <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{AUDIENCE_NOTE}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">Sender name</span>
              <select value={sender} onChange={(e) => setSender(e.target.value)} className={selectCls}>{(setup?.senders ?? ["Dyverify"]).map((s) => <option key={s} value={s}>{s}</option>)}</select>
            </label>
            <div><span className="mb-1 block text-[12px] text-muted-foreground">Gap between texts</span>
              <Segmented value={gap} onChange={setGap} options={[{ value: "15", label: "15 s" }, { value: "30", label: "30 s" }, { value: "60", label: "1 min" }]} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">Send from (Ghana time)</span>
              <select value={fromHour} onChange={(e) => setFromHour(Number(e.target.value))} className={selectCls}>{HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select>
            </label>
            <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">Until</span>
              <select value={toHour} onChange={(e) => setToHour(Number(e.target.value))} className={selectCls}>{HOURS.slice(1).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select>
            </label>
          </div>
          {!hoursOk && <p className="text-[12px] text-danger">The end must be after the start.</p>}
          {people > 0 && hoursOk && (
            <p className="flex items-start gap-1.5 text-[12px] text-muted-foreground"><Clock size={13} className="mt-0.5 shrink-0" />
              <span>About {durationText(sendingTime(people, gapSeconds))} of sending.{ends ? ` Started now, the last one goes around ${formatAdminDate(ends.toISOString())}.` : ""} Texts wait outside the hours you set.</span>
            </p>
          )}
          <button type="button" onClick={() => void start()} disabled={!canStart}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-[13.5px] font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:bg-white/[0.08] disabled:text-faint-foreground">
            <Send size={14} />{starting ? "Starting…" : `Start sending to ${people.toLocaleString()} numbers`}
          </button>
          {blocked && <p className="text-[11.5px] text-faint-foreground">One bulk text at a time: the one above has to finish or be stopped first.</p>}
        </div>
      </div>
    </Panel>
  );
}

const FILTERS: { value: "all" | NumberState; label: string }[] = [
  { value: "all", label: "All" }, { value: "delivered", label: "Delivered" }, { value: "sent", label: "No report yet" },
  { value: "not_delivered", label: "Not delivered" }, { value: "failed", label: "Refused" }, { value: "waiting", label: "Waiting" }, { value: "skipped", label: "Left out" },
];

function SendCard({ send: s, busy, onAct, open: startOpen = false }: { send: BulkSend; busy: boolean; onAct: (s: BulkSend, a: "pause" | "resume" | "stop") => void; open?: boolean }) {
  const [open, setOpen] = useState(false);
  const done = handled(s);
  const pct = s.total ? Math.round((done / s.total) * 100) : 0;
  const left = remaining(s);
  const ends = s.status === "running" ? finishAt(left, s.gap_seconds, s.from_hour, s.to_hour, new Date()) : null;
  const live = s.status === "running" || s.status === "paused";

  return (
    <Panel title={startOpen ? "Sending now" : formatAdminDate(s.created_at)} icon={startOpen ? Send : undefined} action={<Pill tone={phaseTone(s)}>{phaseLabel(s)}</Pill>}>
      <blockquote className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2 text-[13px] leading-5 text-foreground">{s.message}</blockquote>
      <p className="mt-1.5 text-[11.5px] text-faint-foreground">From {s.sender} · one every {s.gap_seconds} s · {hourLabel(s.from_hour)} to {hourLabel(s.to_hour)} Ghana time · started {formatAdminDate(s.created_at)}</p>

      <div className="mt-3">
        <div className="flex items-baseline justify-between text-[12px]">
          <span className="font-semibold tabular-nums text-foreground">{done.toLocaleString()} of {s.total.toLocaleString()} done</span>
          <span className="tabular-nums text-muted-foreground">{pct}%</span>
        </div>
        <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/[0.06]"><div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} /></div>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {s.status === "done" && s.finished_at ? `Finished ${formatAdminDate(s.finished_at)}.`
            : s.status === "stopped" ? `Stopped${s.finished_at ? ` ${formatAdminDate(s.finished_at)}` : ""}. ${count(s, "stopped").toLocaleString()} numbers did not get it.`
            : s.status === "paused" ? `Paused with ${left.toLocaleString()} still to go.`
            : ends ? `${left.toLocaleString()} still to go · last one around ${formatAdminDate(ends.toISOString())}` : "Finishing the last ones."}
        </p>
      </div>

      <div className="mt-3"><StatGrid cols={3}>
        <Stat label="Delivered" value={count(s, "delivered").toLocaleString()} tone="good" note="The network says it reached the phone" />
        <Stat label="Sent, no report yet" value={(count(s, "sent") + count(s, "sending")).toLocaleString()} tone="warn" note="Taken by the provider; report comes later" />
        <Stat label="Not delivered" value={count(s, "not_delivered").toLocaleString()} tone={count(s, "not_delivered") ? "bad" : "muted"} note="Phone off, number dead or blocked" />
        <Stat label="Refused" value={count(s, "failed").toLocaleString()} tone={count(s, "failed") ? "bad" : "muted"} note="The provider would not take it" />
        <Stat label="Left out" value={count(s, "skipped").toLocaleString()} tone="muted" note="Became an agent or has an order on its way" />
        <Stat label="Waiting" value={count(s, "waiting").toLocaleString()} tone="muted" note={s.status === "stopped" ? "Not sent" : "Still to go"} />
      </StatGrid></div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {s.status === "running" && <button type="button" disabled={busy} onClick={() => onAct(s, "pause")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.12] px-3 text-[12.5px] font-semibold text-foreground disabled:opacity-50"><Pause size={13} />Pause</button>}
        {s.status === "paused" && <button type="button" disabled={busy} onClick={() => onAct(s, "resume")} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[12.5px] font-semibold text-primary-foreground disabled:opacity-50"><Play size={13} />Resume</button>}
        {live && <button type="button" disabled={busy} onClick={() => onAct(s, "stop")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-danger/40 px-3 text-[12.5px] font-semibold text-danger disabled:opacity-50"><Square size={12} />Stop</button>}
        <button type="button" onClick={() => setOpen((o) => !o)} className="ml-auto inline-flex items-center gap-1 text-[12px] font-semibold text-primary-glow hover:underline">
          {open ? <>Hide the numbers <ChevronUp size={13} /></> : <>See the numbers <ChevronDown size={13} /></>}
        </button>
      </div>
      {open && <NumberList send={s} />}
    </Panel>
  );
}

function NumberList({ send }: { send: BulkSend }) {
  const [filter, setFilter] = useState<"all" | NumberState>("all");
  const [rows, setRows] = useState<BulkNumber[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    let alive = true;
    loadBulkNumbers(send.id, filter === "all" ? null : filter, limit, 0).then((r) => { if (alive) { setRows(r.rows); setTotal(r.total); } }, (e) => toast.error((e as Error).message));
    return () => { alive = false; };
  }, [send.id, send.updated_at, filter, limit]);

  return (
    <div className="mt-3 border-t border-white/[0.06] pt-3">
      <Segmented value={filter} onChange={(v) => { setFilter(v); setLimit(50); setRows(null); }} options={FILTERS} />
      {rows === null ? <p className="py-5 text-center text-[12px] text-faint-foreground">Loading…</p> : rows.length === 0 ? <p className="py-5 text-center text-[12px] text-faint-foreground">No numbers here.</p> : (
        <>
          <ul className="mt-2 divide-y divide-white/[0.06]">
            {rows.map((n) => (
              <li key={n.phone} className="flex items-center gap-2.5 py-2">
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold tabular-nums text-foreground">{n.phone}</span>
                <span className="hidden truncate text-[11px] text-faint-foreground sm:inline">{n.skipped ? SKIP_LABEL[n.skipped] ?? n.skipped : n.reason ?? ""}</span>
                <Pill tone={stateTone(n.state)}>{STATE_LABEL[n.state]}</Pill>
                <span className="w-28 shrink-0 text-right text-[10.5px] tabular-nums text-faint-foreground">{n.sent_at ? formatAdminDate(n.sent_at) : n.queued_at ? formatAdminDate(n.queued_at) : ""}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11.5px] text-faint-foreground">Showing {rows.length.toLocaleString()} of {total.toLocaleString()}.
            {rows.length < total && <button type="button" onClick={() => setLimit((l) => Math.min(200, l + 50))} disabled={limit >= 200} className="ml-2 font-semibold text-primary-glow hover:underline disabled:opacity-50">Show more</button>}
          </p>
        </>
      )}
    </div>
  );
}
