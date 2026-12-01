import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Wrench, ShieldCheck, MessageCircle, ArrowUpRight } from "lucide-react";
import { useMtnMaintenance, useMtnPausedState } from "@/hooks/useMtnPaused";
import { MTN_BACK_BY, MtnCountdown } from "@/components/shop/MtnPaused";
import { MTN_RETURN_BANNER_END_AT, MtnReturnCard, shouldShowMtnReturn } from "@/components/shop/MtnReturnBanner";
import { useStore } from "@/components/store/StoreShell";
import { storeBase } from "@/lib/storeHost";

/* Store versions of the MTN pause notice: in the store's own voice, never our name, channel or prices. A store's
   configured support link may be its own group or channel; without one we never promise WhatsApp updates. */
export function StoreMtnBanner() {
  const show = useMtnMaintenance();
  const store = useStore();
  const whatsapp = store.support?.whatsapp_url ?? null;
  if (!show) return null;
  return (
    <section className="yg-mtnbar" aria-label="MTN service update">
      <div className="yg-mtnbar__inner">
        <span className="yg-mtnbar__icon" aria-hidden="true"><MessageCircle size={27} strokeWidth={2.2} /></span>
        <div className="yg-mtnbar__copy">
          <p className="yg-mtnbar__tag">MTN service update</p>
          <h2>{whatsapp ? "Want to know when MTN is back?" : "MTN orders are paused for now"}</h2>
          <p>{whatsapp ? `Follow ${store.store_name} on WhatsApp for the first update when MTN ordering opens again.` : `New MTN orders are paused during portal maintenance (until about ${MTN_BACK_BY}).`}</p>
          <MtnCountdown />
        </div>
        {whatsapp && <a href={whatsapp} target="_blank" rel="noreferrer" className="yg-mtnbar__cta">Get updates on WhatsApp <ArrowUpRight size={17} /></a>}
      </div>
      <p className="yg-mtnbar__other">Telecel and AirtelTigo are working normally.</p>
    </section>
  );
}

/** The same good news in the store's own branding, with a store-local dismissal and MTN catalogue link. */
export function StoreMtnReturnBanner() {
  const store = useStore();
  const paused = useMtnPausedState();
  const dismissKey = `yg-store-mtn-return-20261201-dismissed:${store.slug}`;
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(dismissKey) === "1"; } catch { return false; }
  });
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
    try { localStorage.setItem(dismissKey, "1"); } catch { /* Keep it dismissed for this render when storage is unavailable. */ }
  };

  return <MtnReturnCard className="st-mtnback" href={`${storeBase(store.slug)}/bundles?network=mtn`} onDismiss={dismiss} />;
}

export function StoreMtnPanel({ onOther, trackHref }: { onOther: () => void; trackHref: string }) {
  const store = useStore();
  const whatsapp = store.support?.whatsapp_url ?? null;
  return (
    <section className="onyx-panel rounded-2xl border border-[#f7a701]/50 p-4">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#fff4d6] text-[#3d2a00]"><Wrench size={19} /></span>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">MTN service notice</p>
          <h3 className="text-[16px] font-bold text-foreground">MTN orders are paused for now</h3>
        </div>
      </div>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted-foreground">MTN is carrying out major portal maintenance, expected to run until <b className="text-foreground">{MTN_BACK_BY}</b>. This is a network-wide issue from MTN itself, so new MTN orders can't be placed until it is done.</p>
      {whatsapp && <a href={whatsapp} target="_blank" rel="noreferrer" className="yg-store-wa mt-4 flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-center text-[13.5px] font-bold"><MessageCircle size={19} />Get MTN updates from {store.store_name} on WhatsApp <ArrowUpRight size={16} /></a>}
      <div className="mt-3 flex gap-2 rounded-xl bg-primary/[0.08] p-3 text-[13px] text-foreground">
        <ShieldCheck size={17} className="mt-0.5 shrink-0 text-primary-glow" />
        <p>Already have a <b>Processing</b> order? It is safe and will be delivered as soon as the maintenance ends, or earlier if the portal opens briefly.</p>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={onOther} className="onyx-btn-primary rounded-full px-4 py-2 text-[13px] font-semibold">Buy Telecel or AirtelTigo</button>
        <Link to={trackHref} className="rounded-full border border-white/[0.12] px-4 py-2 text-[13px] font-semibold text-foreground">Track my order</Link>
      </div>
    </section>
  );
}
