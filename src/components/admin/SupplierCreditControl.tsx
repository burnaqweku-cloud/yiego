import { useState } from "react";
import { CheckCircle2, Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { creditMatches, canMarkSupplierCredit, setSupplierCredit, type SupplierCredit, type SupplierCreditOrder } from "@/lib/supplierCredit";

export default function SupplierCreditControl({ order, credit, onSaved }: {
  order: SupplierCreditOrder; credit?: SupplierCredit; onSaved: () => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const confirmed = creditMatches(order, credit);
  const save = async () => {
    if (busy || note.trim().length < 5) return;
    if (!window.confirm(confirmed ? "Withdraw this confirmation? Retry will be blocked again until the supplier's refund is on record." : "Confirm the supplier credited us back for this order? Retry and Try another supplier will be able to send it again. The customer is not refunded and the order status does not change.")) return;
    setBusy(true);
    try { await setSupplierCredit(order.id, !confirmed, note); await onSaved(); setNote(""); toast.success(confirmed ? "Confirmation withdrawn. Retry is blocked again." : "Supplier credit confirmed. Retry and Try another supplier are open for this order."); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not save confirmation."); }
    finally { setBusy(false); }
  };
  return <section className="space-y-3 border-y border-border py-4">
    <p className={`flex items-center gap-2 text-sm font-semibold ${confirmed ? "text-success" : "text-amber"}`}><CheckCircle2 size={16} />{confirmed ? "Supplier credit confirmed" : "Supplier credit not confirmed"}</p>
    {!confirmed && canMarkSupplierCredit(order) && <p className="text-sm text-muted-foreground">Retry stays blocked until the supplier's refund is on record. If the supplier credited you back, record it here.</p>}
    {credit && <><p className="break-words text-sm text-muted-foreground">{credit.note}</p><p className="text-xs text-faint-foreground">{new Date(credit.at).toLocaleString("en-GH", { timeZone: "Africa/Accra" })}</p></>}
    {canMarkSupplierCredit(order) && <><label className="block space-y-2 text-sm text-foreground"><span>{confirmed ? "Reason for clearing confirmation" : "Supplier's confirmation (their reference, or what their dashboard shows)"}</span><textarea className="onyx-field min-h-20" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label><Button variant="ghost" size="sm" disabled={busy || note.trim().length < 5} onClick={() => void save()}>{busy ? <Loader2 className="animate-spin" /> : confirmed ? <Undo2 /> : <CheckCircle2 />}{confirmed ? "Clear confirmation" : "Mark supplier credit confirmed"}</Button></>}
  </section>;
}