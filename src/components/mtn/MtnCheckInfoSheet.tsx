import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { Check, Clock, X } from "lucide-react";
import Modal from "@/components/ui/modal";
import { FlowHeader } from "@/components/flows/flow-parts";
import { checkNumbersFull } from "@/lib/mtnCheck";

/* The ⓘ sheet: why check, what the colours mean, and that you can still buy. */
export default function MtnCheckInfoSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [canSubmit, setCanSubmit] = useState(false);
  useEffect(() => {
    let live = true;
    setCanSubmit(false);
    if (open) void checkNumbersFull([]).then((r) => { if (live) setCanSubmit(r.canSubmit); }).catch(() => { /* No submit guidance until the checker confirms it. */ });
    return () => { live = false; };
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} label="About the MTN number check">
      <FlowHeader title="Is your MTN number approved?" subtitle="Approved numbers get data without a verification wait. Others can take a few weeks." onClose={onClose} />
      <div className="space-y-4 px-5 pb-[max(28px,env(safe-area-inset-bottom))] pt-3 text-[13.5px] leading-6 text-muted-foreground">
        <p>MTN verifies every number the first time it receives a bundle from our supplier. Until a number is approved, orders to it can take a few weeks instead of the usual delivery time. Checking first tells you what to expect before you pay.</p>
        <div className="space-y-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-faint-foreground">What the colours mean</p>
          <p className="flex gap-2.5"><Check size={16} className="mt-1 shrink-0 text-primary-glow" /><span><b className="text-foreground">Approved.</b> Bundles to this number go through without the verification wait.</span></p>
          <p className="flex gap-2.5"><Clock size={16} className="mt-1 shrink-0 text-amber" /><span><b className="text-foreground">Not yet approved.</b> You can still buy. Your order goes through once MTN approves the number, which can take a few weeks. After that, every order to it is fast.</span></p>
          <p className="flex gap-2.5"><X size={16} className="mt-1 shrink-0 text-danger" /><span><b className="text-foreground">Not an MTN number</b> or <b className="text-foreground">blocked.</b> This bundle can't be sent to it.</span></p>
        </div>
        {canSubmit && <p><b className="text-foreground">Not approved yet?</b> Tap <b className="text-foreground">Submit this number for MTN verification</b> and we'll put it in MTN's queue for you, free, no order needed. You can still buy while you wait.</p>}
        <p>Checking is free, needs no account, and does nothing to the number. It only tells you where it stands.</p>
        <Link to="/check-mtn" onClick={onClose} className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-primary-glow">Check many numbers at once →</Link>
      </div>
    </Modal>
  );
}
