import { useEffect, useState } from "react";
import { ArrowRight, Check, X } from "lucide-react";
import { Link } from "react-router-dom";
import { useMtnPausedState } from "@/hooks/useMtnPaused";

export const MTN_RETURN_BANNER_END_AT = Date.parse("2026-12-04T08:00:00Z");
const DISMISS_KEY = "yg-mtn-return-20261201-dismissed";

export function shouldShowMtnReturn(paused: boolean | null, now: number, dismissed: boolean): boolean {
  return paused === false && now < MTN_RETURN_BANNER_END_AT && !dismissed;
}

function wasDismissed(): boolean {
  try { return localStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
}

export function MtnReturnCard({ href, onDismiss, className = "" }: { href: string; onDismiss: () => void; className?: string }) {
  return (
    <section className={`yg-mtnback ${className}`} aria-labelledby="mtn-return-title">
      <div className="yg-mtnback__inner">
        <span className="yg-mtnback__badge" aria-hidden="true"><Check size={21} strokeWidth={3} /></span>
        <div className="yg-mtnback__copy">
          <p className="yg-mtnback__tag"><span aria-hidden="true" /> Good news</p>
          <h2 id="mtn-return-title">MTN orders are back</h2>
          <p className="yg-mtnback__sub">You can now place your MTN order again.</p>
        </div>
        <Link to={href} className="yg-mtnback__cta">
          <span className="yg-mtnback__cta-full">Buy MTN data</span>
          <span className="yg-mtnback__cta-short">Buy now</span>
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
        <button type="button" className="yg-mtnback__dismiss" onClick={onDismiss} aria-label="Dismiss MTN return banner">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** A compact, temporary celebration of MTN reopening; it never overrides a live network pause. */
export default function MtnReturnBanner() {
  const paused = useMtnPausedState();
  const [dismissed, setDismissed] = useState(wasDismissed);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const wait = MTN_RETURN_BANNER_END_AT - Date.now();
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), wait + 50);
    return () => window.clearTimeout(timer);
  }, []);

  if (!shouldShowMtnReturn(paused, now, dismissed)) return null;

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* A dismissed banner still stays dismissed for this render. */ }
  };

  return <MtnReturnCard href="/shop" onDismiss={dismiss} />;
}
