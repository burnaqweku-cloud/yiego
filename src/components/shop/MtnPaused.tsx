import { Link } from "react-router-dom";
import { useEffect, useState, type ReactNode } from "react";
import { Wrench, ShieldCheck, ArrowRight, ArrowUpRight, MessageCircle, PauseCircle } from "lucide-react";
import { useMtnMaintenance } from "@/hooks/useMtnPaused";
import { WHATSAPP_CHANNEL_URL } from "@/lib/site";

export const MTN_BACK_BY = "1 December 2026";
/* Current notice wording (28 Dec 2026, owner: MTN's December data allocation is used up across sellers; MTN orders
   open again on 1 January 2027). Plain English; names no one, so the store versions can reuse it. */
export const MTN_PAUSE_SHORT = "MTN data for December has run out, so new MTN orders are paused until 1 January 2027.";
export const MTN_PAUSE_LEAD = "MTN data for December has been used up. This affects data sellers across Ghana, not just us. New MTN orders are paused and open again on 1 January 2027.";
export const MTN_PAUSE_SAFE = "It is safe and tracked. It will be delivered as soon as MTN opens again.";
/** MTN reopens by itself at this moment (midnight Ghana time); a one-off database job unpauses it. */
export const MTN_BACK_AT = Date.parse("2026-12-01T00:00:00Z");

/** Live countdown to MTN reopening. Wording names no one, so stores can use it too. */
export function MtnCountdown({ className = "" }: { className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = MTN_BACK_AT - now;
  if (left < -6 * 3600_000) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const s = Math.max(0, Math.floor(left / 1000));
  const parts = [[Math.floor(s / 3600), "hr"], [Math.floor((s % 3600) / 60), "min"], [s % 60, "sec"]] as const;
  return (
    <div className={`mt-2 inline-flex flex-wrap items-center gap-2 rounded-xl border-2 px-3 py-2 ${className}`} style={{ background: "#ffffff", borderColor: "#f7a701", color: "#06402c" }} role="timer" aria-live="off">
      <span className="text-[12px] font-bold uppercase tracking-wide" style={{ color: "#06402c", opacity: 1 }}>{left > 0 ? "MTN opens at 12:00 a.m. in" : "MTN is opening now"}</span>
      {left > 0 && parts.map(([v, u]) => (
        <span key={u} className="font-mono text-[18px] font-extrabold tabular-nums" style={{ color: "#06402c", opacity: 1 }}>{pad(v)}<small className="ml-0.5 text-[11px] font-semibold" style={{ color: "#06402c", opacity: 0.75 }}>{u}</small></span>
      ))}
    </div>
  );
}

/** The special portal-maintenance notice under the header on every main-site page. */
export function MtnPauseBanner() {
  const show = useMtnMaintenance();
  if (!show) return null;
  return (
    <section className="yg-mtnbar" aria-labelledby="mtn-whatsapp-title">
      <div className="yg-mtnbar__inner">
        <span className="yg-mtnbar__icon" aria-hidden="true"><MessageCircle size={27} strokeWidth={2.2} /></span>
        <div className="yg-mtnbar__copy">
          <p className="yg-mtnbar__tag">MTN service update</p>
          <h2 id="mtn-whatsapp-title">Want to know when MTN is back?</h2>
          <p>{MTN_PAUSE_SHORT} Join our free WhatsApp channel and we’ll tell you the moment MTN orders open again.</p>
        </div>
        <a href={WHATSAPP_CHANNEL_URL} target="_blank" rel="noreferrer" className="yg-mtnbar__cta">Join WhatsApp channel <ArrowUpRight size={17} /></a>
      </div>
      <p className="yg-mtnbar__other">Telecel and AirtelTigo are working normally. <Link to="/shop">Buy another network <ArrowRight size={13} /></Link></p>
    </section>
  );
}

/** Takes the place of the MTN bundle list while MTN is switched off and this special notice is on. */
export function MtnPausedPanel({ onOther }: { onOther?: () => void }) {
  return (
    <div className="yg-mtnoff">
      <div className="yg-mtnoff__head">
        <span className="yg-mtnoff__icon"><Wrench size={20} /></span>
        <div>
          <p className="yg-mtnoff__tag">MTN service notice</p>
          <h4>MTN orders are paused for now</h4>
        </div>
      </div>
      <p className="yg-mtnoff__lead">{MTN_PAUSE_LEAD}</p>
      <a href={WHATSAPP_CHANNEL_URL} target="_blank" rel="noreferrer" className="yg-mtnoff__whatsapp">
        <span className="yg-mtnoff__waicon" aria-hidden="true"><MessageCircle size={24} /></span>
        <span><b>Know when MTN is back</b><small>We post on our WhatsApp channel the moment MTN orders open.</small></span>
        <span className="yg-mtnoff__wacta">Get notified <ArrowUpRight size={16} /></span>
      </a>
      <div className="yg-mtnoff__safe">
        <ShieldCheck size={18} />
        <p>Already have a <b>Processing</b> order? {MTN_PAUSE_SAFE}</p>
      </div>
      <div className="yg-mtnoff__foot">
        {onOther && <button type="button" onClick={onOther} className="onyx-btn-primary">Buy Telecel or AirtelTigo</button>}
        <Link to="/track" className="onyx-btn-ghost">Track my order</Link>
      </div>
    </div>
  );
}

/** "Get notified" WhatsApp row for wherever an MTN bundle is picked while MTN is paused (home board, MTN page, prices,
   buy sheet). The href defaults to our channel; store versions pass the store's own WhatsApp and note instead. */
export function MtnNotifyLink({ href = WHATSAPP_CHANNEL_URL, note = "We post on our WhatsApp channel the moment MTN orders open." }: { href?: string; note?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="yg-mtnoff__whatsapp yg-mtnnotify">
      <span className="yg-mtnoff__waicon" aria-hidden="true"><MessageCircle size={22} /></span>
      <span><b>Know when MTN is back</b><small>{note}</small></span>
      <span className="yg-mtnoff__wacta">Get notified <ArrowUpRight size={16} /></span>
    </a>
  );
}

/** The note at the top of a price board's MTN list while MTN is paused and the notice is on (main site only). */
export function MtnBoardNote({ children }: { children?: ReactNode }) {
  return (
    <div className="board-paused" role="status">
      <PauseCircle size={20} className="board-paused__icon" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="board-paused__title">MTN bundles are paused for now</p>
        <p className="board-paused__why">{MTN_PAUSE_SHORT}</p>
        <MtnNotifyLink />
        {children}
      </div>
    </div>
  );
}
