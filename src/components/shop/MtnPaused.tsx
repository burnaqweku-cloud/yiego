import { Link } from "react-router-dom";
import { Wrench, ShieldCheck, ArrowRight, ArrowUpRight, MessageCircle } from "lucide-react";
import { useMtnMaintenance } from "@/hooks/useMtnPaused";
import { WHATSAPP_CHANNEL_URL } from "@/lib/site";

export const MTN_BACK_BY = "1 December 2026";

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
          <h2 id="mtn-whatsapp-title">Be the first to know when MTN is back</h2>
          <p>New MTN orders are paused during portal maintenance (until about {MTN_BACK_BY}). Join our free WhatsApp channel and we’ll post there as soon as ordering opens again.</p>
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
      <p className="yg-mtnoff__lead">MTN is carrying out major portal maintenance, expected to run until <b>{MTN_BACK_BY}</b>. This is a network-wide issue from MTN itself, so new MTN orders can't be placed until it is done.</p>
      <a href={WHATSAPP_CHANNEL_URL} target="_blank" rel="noreferrer" className="yg-mtnoff__whatsapp">
        <span className="yg-mtnoff__waicon" aria-hidden="true"><MessageCircle size={24} /></span>
        <span><b>Don’t miss MTN coming back</b><small>Join our WhatsApp channel for the first update.</small></span>
        <span className="yg-mtnoff__wacta">Get notified <ArrowUpRight size={16} /></span>
      </a>
      <div className="yg-mtnoff__safe">
        <ShieldCheck size={18} />
        <p>Already have a <b>Processing</b> order? It is safe and accounted for. It will be delivered as soon as the maintenance ends, or earlier if the portal opens briefly.</p>
      </div>
      <div className="yg-mtnoff__foot">
        {onOther && <button type="button" onClick={onOther} className="onyx-btn-primary">Buy Telecel or AirtelTigo</button>}
        <Link to="/track" className="onyx-btn-ghost">Track my order</Link>
      </div>
    </div>
  );
}
