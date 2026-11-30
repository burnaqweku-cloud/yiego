import { Link } from "react-router-dom";
import { Wrench, ShieldCheck, MessageCircle, ArrowUpRight } from "lucide-react";
import { useMtnMaintenance } from "@/hooks/useMtnPaused";
import { MTN_BACK_BY, MtnCountdown } from "@/components/shop/MtnPaused";
import { useStore } from "@/components/store/StoreShell";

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
