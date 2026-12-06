import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Clock, Coins, MessageSquareText, Pause, Play, RefreshCw, Send, Square, TriangleAlert, Users } from "lucide-react";
import { toast } from "sonner";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { Panel, Pill, Segmented, Stat, StatGrid, inputCls, type Tone } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-data";
import { cn } from "@/lib/utils";
import {
  AGENT_STATUS_LABEL, AUDIENCE_LABEL, EMPTY_FORM, ORDER_LABEL, creditCheck, creditsFor, creditsUsed, NETWORKS, ONE_TEXT, SKIP_LABEL, STATE_LABEL, buildFilters, count, durationText, filterSummary, finishAt, handled, hasFilters, hourLabel,
  loadBulkNumbers, loadBulkPreview, loadBulkSends, loadBulkSetup, phaseLabel, phaseOf, problemText, remaining, sendingTime, setBulkSend, startBulkSend, textProblem,
  type AgentStatus, type Audience, type BulkNumber, type BulkPerson, type BulkSend, type BulkSetup, type FilterForm, type NumberState, type OrderBy,
} from "@/lib/bulkSms";

/* Admin → SMS → Bulk texts (6 Dec 2026). One text to many people, one number at a time. The database sends them
   (lib/bulkSms explains how), so the page can be closed; it only shows where each send stands. */

const DEFAULT_TEXT = "Good news! Fast delivery is back. Your orders now arrive in minutes again. Buy now at datayego.com";
const AUDIENCE_NOTE = "Everyone who has had an order delivered on datayego.com, texted on their own number (account phone, else the number they typed at checkout). Never agents, store customers, admins, or anyone with an order still on its way.";
const AGENTS_NOTE = "Main agents only, on their contact number. Never sub-agents (they only know their parent's store) or admins.";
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
  const [audience, setAudience] = useState<Audience>("own_customers");
  const [form, setForm] = useState<FilterForm>(EMPTY_FORM);
  const [starting, setStarting] = useState(false);

  const filters = useMemo(() => buildFilters(audience, form), [audience, form]);
  const filtersKey = JSON.stringify([audience, filters]);
  const [preview, setPreview] = useState<{ key: string; count: number; rows: BulkPerson[] } | null>(null);
  const [previewLimit, setPreviewLimit] = useState(20);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => { setPreviewLimit(20); }, [filtersKey]);
  useEffect(() => {
    let alive = true; setPreviewError(null);
    const t = window.setTimeout(() => {
      loadBulkPreview(audience, filters, previewLimit).then(
        (r) => { if (alive) setPreview({ key: filtersKey, ...r }); },
        (e) => { if (alive) setPreviewError((e as Error).message); });
    }, 400);
    return () => { alive = false; window.clearTimeout(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtersKey, previewLimit]);

  const fresh = preview?.key === filtersKey;
  const people = fresh ? preview.count : 0;
  const problem = textProblem(text);
  const gapSeconds = Number(gap);
  const ends = useMemo(() => finishAt(people, gapSeconds, fromHour, toHour, new Date()), [people, gapSeconds, fromHour, toHour]);
  const hoursOk = toHour > fromHour;
  const canStart = !blocked && !starting && !problem && hoursOk && fresh && people > 0 && Boolean(setup?.senders.includes(sender));
  const summary = filterSummary(audience, filters);
  const set = (patch: Partial<FilterForm>) => setForm((f) => ({ ...f, ...patch }));

  const start = async () => {
    if (!canStart) return;
    if (!window.confirm(`Send this text to ${people.toLocaleString()} numbers (${AUDIENCE_LABEL[audience]}: ${summary.join(", ")}), one every ${gapSeconds} seconds, ${hourLabel(fromHour)} to ${hourLabel(toHour)} Ghana time?\n\n"${text.trim()}"\n\nA text that has gone can't be taken back.`)) return;
    setStarting(true);
    try { await startBulkSend({ message: text.trim(), sender, audience, filters, gap: gapSeconds, fromHour, toHour }); toast.success("Started. You can close this page: the server keeps sending."); await onStarted(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setStarting(false); }
  };

  const agentCounts = setup?.audiences.find((a) => a.id === "agents")?.counts ?? {};

  return (
    <Panel title="New bulk text" icon={MessageSquareText}>
      <div className="space-y-4">
        <section>
          <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">1. Who gets it</h3>
          <Segmented value={audience} onChange={(v) => setAudience(v)} options={[
            { value: "own_customers", label: `Our own customers${setup ? ` (${(setup.audiences.find((a) => a.id === "own_customers")?.count ?? 0).toLocaleString()})` : ""}` },
            { value: "agents", label: "Agents" },
          ]} />
          <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{audience === "agents" ? AGENTS_NOTE : AUDIENCE_NOTE}</p>
          <div className="mt-3"><Filters audience={audience} form={form} set={set} agentCounts={agentCounts} /></div>
        </section>

        <section className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[12.5px] font-semibold text-foreground"><Users size={13} className="mr-1 inline text-primary-glow" />
              {fresh ? <><span className="text-[19px] tabular-nums">{people.toLocaleString()}</span> numbers match</> : "Counting…"}
            </p>
            {hasFilters(filters) && <button type="button" onClick={() => setForm({ ...EMPTY_FORM, agentStatus: form.agentStatus, orderBy: form.orderBy })} className="text-[11.5px] font-semibold text-primary-glow hover:underline">Clear filters</button>}
          </div>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">{summary.join(" · ")}</p>
          {previewError && <p className="mt-1 text-[12px] text-danger">{previewError}</p>}
          {fresh && <PreviewList rows={preview.rows} total={people} agents={audience === "agents"} onMore={() => setPreviewLimit((l) => Math.min(200, l + 40))} canMore={previewLimit < 200} />}
        </section>

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-[12.5px] font-semibold text-foreground">2. The text</h3>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={400} aria-label="The text"
              className="w-full rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-2 text-[13.5px] leading-5 text-foreground placeholder:text-faint-foreground focus:border-primary/50 focus:outline-none" />
            <p className={cn("text-[11.5px] tabular-nums", text.length > ONE_TEXT ? "text-danger" : "text-faint-foreground")}>{text.length} / {ONE_TEXT} characters · one text</p>
            {problem
              ? <p className="flex items-start gap-1.5 text-[12px] text-danger"><TriangleAlert size={13} className="mt-0.5 shrink-0" />{problemText(problem)}</p>
              : <p className="flex items-start gap-1.5 text-[12px] text-success"><CheckCircle2 size={13} className="mt-0.5 shrink-0" />No words the networks drop. Fits in one text.</p>}
            <p className="text-[11px] leading-4 text-faint-foreground">Networks drop texts with data, bundle, airtime, network names, sizes like 2GB, web links or exam names. datayego.com is fine.</p>
          </div>

          <div className="space-y-3">
            <h3 className="text-[12.5px] font-semibold text-foreground">3. How it goes out</h3>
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
            {fresh && people > 0 && <CostLine texts={people} credits={setup?.credits ?? null} />}
            <button type="button" onClick={() => void start()} disabled={!canStart}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-[13.5px] font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:bg-white/[0.08] disabled:text-faint-foreground">
              <Send size={14} />{starting ? "Starting…" : fresh ? `Start sending to ${people.toLocaleString()} numbers` : "Counting…"}
            </button>
            {blocked && <p className="text-[11.5px] text-faint-foreground">One bulk text at a time: the one above has to finish or be stopped first.</p>}
            {fresh && people === 0 && <p className="text-[11.5px] text-faint-foreground">Nobody matches these filters.</p>}
          </div>
        </section>
      </div>
    </Panel>
  );
}

function CostLine({ texts, credits }: { texts: number; credits: BulkSetup["credits"] }) {
  const left = credits?.remaining ?? null;
  const check = creditCheck(texts, left);
  const stale = Boolean(credits?.updated_at && Date.now() - Date.parse(credits.updated_at) > 24 * 3_600_000);
  return (
    <div className={cn("rounded-lg border p-2.5 text-[12px]", check.tone === "warn" ? "border-amber/40 bg-amber/[0.08]" : "border-white/[0.07] bg-white/[0.02]")}>
      <p className="flex items-center gap-1.5 font-semibold text-foreground"><Coins size={13} className="text-primary-glow" />Costs about {creditsFor(texts).toLocaleString()} SMS credits (1 per text)</p>
      <p className="mt-0.5 text-muted-foreground">
        {left == null ? "Credits left on Vynfy: not known yet. It shows after the next text goes out." : <>Credits left on Vynfy: <span className="font-semibold tabular-nums text-foreground">{left.toLocaleString()}</span>{credits?.updated_at ? ` (as of ${formatAdminDate(credits.updated_at)})` : ""}.</>}
      </p>
      {stale && <p className="mt-0.5 text-faint-foreground">That figure is old. Vynfy tells us the real one with every text we send, so it updates as soon as the first text goes. Check your Vynfy balance if you are not sure.</p>}
      {check.short != null && <p className="mt-1 font-semibold text-amber">Not enough for all of them: {check.short.toLocaleString()} short. Top up Vynfy first. If the credits run out, the send pauses itself and you get a phone alert.</p>}
    </div>
  );
}

const fieldLabel = "mb-1 block text-[12px] text-muted-foreground";
const chip = (on: boolean) => cn("h-8 rounded-full border px-3 text-[12px] font-semibold", on ? "border-primary/60 bg-primary/[0.12] text-foreground" : "border-white/[0.12] text-muted-foreground hover:text-foreground");

function Filters({ audience, form, set, agentCounts }: { audience: Audience; form: FilterForm; set: (p: Partial<FilterForm>) => void; agentCounts: Partial<Record<AgentStatus, number>> }) {
  const recent = (
    <div>
      <span className={fieldLabel}>Leave out anyone we texted in the last</span>
      <Segmented value={form.skipDays} onChange={(v) => set({ skipDays: v })} options={[{ value: "0", label: "Off" }, { value: "3", label: "3 days" }, { value: "7", label: "7 days" }, { value: "14", label: "14 days" }, { value: "30", label: "30 days" }]} />
    </div>
  );
  if (audience === "agents") return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div>
        <span className={fieldLabel}>Which agents</span>
        <Segmented value={form.agentStatus} onChange={(v) => set({ agentStatus: v })} options={(Object.keys(AGENT_STATUS_LABEL) as AgentStatus[]).map((k) => ({ value: k, label: `${AGENT_STATUS_LABEL[k]}${agentCounts[k] != null ? ` (${agentCounts[k]})` : ""}` }))} />
      </div>
      {recent}
    </div>
  );
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div className="lg:col-span-2">
        <span className={fieldLabel}>Who gets it first</span>
        <Segmented value={form.orderBy} onChange={(v) => set({ orderBy: v })} options={(Object.keys(ORDER_LABEL) as OrderBy[]).map((k) => ({ value: k, label: ORDER_LABEL[k] }))} />
        <p className="mt-1 text-[11px] leading-4 text-faint-foreground">{form.orderBy === "most_orders" ? "Customers with the most orders get it first (then the ones who spent most)." : "The customers who bought most recently get it first."}</p>
      </div>
      <div>
        <span className={fieldLabel}>Times bought</span>
        <Segmented value={form.times} onChange={(v) => set({ times: v })} options={[{ value: "any", label: "Any" }, { value: "once", label: "Once only" }, { value: "2plus", label: "2+" }, { value: "5plus", label: "5+" }, { value: "custom", label: "From–to" }]} />
        {form.times === "custom" && (
          <div className="mt-1.5 flex items-center gap-2 text-[12px] text-muted-foreground">
            <input value={form.minOrders} onChange={(e) => set({ minOrders: e.target.value.replace(/\D/g, "") })} inputMode="numeric" placeholder="From" className={cn(inputCls, "w-24")} aria-label="At least this many orders" />
            to
            <input value={form.maxOrders} onChange={(e) => set({ maxOrders: e.target.value.replace(/\D/g, "") })} inputMode="numeric" placeholder="To" className={cn(inputCls, "w-24")} aria-label="At most this many orders" />
            orders
          </div>
        )}
      </div>
      <div>
        <span className={fieldLabel}>Last bought</span>
        <Segmented value={form.last} onChange={(v) => set({ last: v })} options={[{ value: "any", label: "Any time" }, { value: "within", label: "In the last…" }, { value: "before", label: "Not for…" }]} />
        {form.last !== "any" && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
            <input value={form.days} onChange={(e) => set({ days: e.target.value.replace(/\D/g, "") })} inputMode="numeric" className={cn(inputCls, "w-20")} aria-label="Days" />
            days{form.last === "before" ? " or more" : ""}
            {["7", "14", "30", "60"].map((d) => <button key={d} type="button" onClick={() => set({ days: d })} className={chip(form.days === d)}>{d}</button>)}
          </div>
        )}
      </div>
      <div>
        <span className={fieldLabel}>Network they bought</span>
        <div className="flex flex-wrap gap-1.5">
          {NETWORKS.map((n) => {
            const on = form.networks.includes(n.id);
            return <button key={n.id} type="button" aria-pressed={on} onClick={() => set({ networks: on ? form.networks.filter((x) => x !== n.id) : [...form.networks, n.id] })} className={chip(on)}>{n.label}</button>;
          })}
          <span className="self-center text-[11px] text-faint-foreground">{form.networks.length === 0 ? "None picked = any network" : ""}</span>
        </div>
      </div>
      <div>
        <span className={fieldLabel}>Account or guest</span>
        <Segmented value={form.who} onChange={(v) => set({ who: v })} options={[{ value: "any", label: "Everyone" }, { value: "account", label: "Has an account" }, { value: "guest", label: "Guests only" }]} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="block"><span className={fieldLabel}>Spent at least (GH₵)</span>
          <input value={form.minSpent} onChange={(e) => set({ minSpent: e.target.value.replace(/[^\d.]/g, "") })} inputMode="decimal" placeholder="Any" className={inputCls} />
        </label>
        <label className="block"><span className={fieldLabel}>First order since</span>
          <input type="date" value={form.since} onChange={(e) => set({ since: e.target.value })} className={inputCls} />
        </label>
      </div>
      {recent}
    </div>
  );
}

function PreviewList({ rows, total, agents, onMore, canMore }: { rows: BulkPerson[]; total: number; agents: boolean; onMore: () => void; canMore: boolean }) {
  const [open, setOpen] = useState(false);
  if (!total) return null;
  return (
    <div className="mt-2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 text-[12px] font-semibold text-primary-glow hover:underline">
        {open ? <>Hide who they are <ChevronUp size={13} /></> : <>See who they are <ChevronDown size={13} /></>}
      </button>
      {open && (
        <>
          <ul className="mt-1.5 divide-y divide-white/[0.06]">
            {rows.map((p) => (
              <li key={p.phone} className="py-1.5 text-[12px]">
                <div className="flex items-center gap-2.5">
                  <span className="font-semibold tabular-nums text-foreground">{p.phone}</span>
                  {p.last_at && <span className="ml-auto shrink-0 text-[10.5px] tabular-nums text-faint-foreground">last bought {formatAdminDate(p.last_at)}</span>}
                </div>
                <p className="text-muted-foreground">
                  {agents ? (p.agent_status ? AGENT_STATUS_LABEL[p.agent_status] : "") : <>
                    {p.orders === 1 ? "1 order" : `${p.orders ?? 0} orders`} · GH₵{Number(p.spent ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    {p.networks?.length ? ` · ${p.networks.map((n) => NETWORKS.find((x) => x.id === n)?.label ?? n).join(", ")}` : ""} · {p.account ? "account" : "guest"}
                  </>}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11.5px] text-faint-foreground">Showing {rows.length.toLocaleString()} of {total.toLocaleString()}, in the order they get it.
            {rows.length < total && canMore && <button type="button" onClick={onMore} className="ml-2 font-semibold text-primary-glow hover:underline">Show more</button>}
          </p>
        </>
      )}
    </div>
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
      <p className="mt-1.5 flex flex-wrap items-center gap-1 text-[11.5px] text-muted-foreground"><span className="font-semibold text-foreground">{AUDIENCE_LABEL[s.audience] ?? s.audience}:</span>{filterSummary(s.audience, s.filters).map((t) => <Pill key={t}>{t}</Pill>)}</p>
      <p className="mt-1 text-[11.5px] text-faint-foreground">From {s.sender} · one every {s.gap_seconds} s · {hourLabel(s.from_hour)} to {hourLabel(s.to_hour)} Ghana time · started {formatAdminDate(s.created_at)}</p>

      <div className="mt-3">
        <div className="flex items-baseline justify-between text-[12px]">
          <span className="font-semibold tabular-nums text-foreground">{done.toLocaleString()} of {s.total.toLocaleString()} done</span>
          <span className="tabular-nums text-muted-foreground">{pct}%</span>
        </div>
        <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/[0.06]"><div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} /></div>
        {s.status === "paused" && s.pause_reason === "refused" && (
          <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/[0.06] p-2 text-[12px] text-danger"><TriangleAlert size={13} className="mt-0.5 shrink-0" />
            Paused by itself: the SMS provider refused 5 texts in a row, most likely no credits left. Top up Vynfy and it carries on by itself from where it stopped (it tries one text every 10 minutes), or press Resume.</p>
        )}
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          <span className="font-semibold text-foreground">{creditsUsed(s).toLocaleString()} credits used</span> · {s.status === "done" && s.finished_at ? `Finished ${formatAdminDate(s.finished_at)}.`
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
