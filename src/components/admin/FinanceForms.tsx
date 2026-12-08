import { useState, useEffect } from "react";
import { toast } from "sonner";
import Modal from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { adminDatabase } from "@/lib/admin-data";
import { formatGHS } from "@/lib/format";
import { Field, inputCls } from "@/components/admin/ui";

type Supplier = { code: string; name: string; fee_rate: number };
const nowLocal = () => { const d = new Date(); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const toIso = (local: string) => new Date(local).toISOString();
const rpc = (fn: string, args: Record<string, unknown>) => (adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }> }).rpc(fn, args);

function Shell({ open, onClose, title, children, onSubmit, busy, submitLabel }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; onSubmit: () => void; busy: boolean; submitLabel: string }) {
  return (
    <Modal open={open} onClose={onClose} label={title}>
      <div className="w-[min(92vw,420px)] p-5">
        <h2 className="text-[17px] font-semibold text-foreground">{title}</h2>
        <div className="mt-4 space-y-3">{children}</div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={onSubmit} disabled={busy}>{busy ? "Saving…" : submitLabel}</Button>
        </div>
      </div>
    </Modal>
  );
}

const PaidFrom = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <Field label="Paid from">
    <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
      <option value="outside_funding">Money from outside the business</option>
      <option value="bank">The business bank account</option>
      <option value="bank2">Bank 2 (Jude · 0557375894)</option>
    </select>
  </Field>
);

export function RecordTopupModal({ open, onClose, actorId, suppliers, onDone }: { open: boolean; onClose: () => void; actorId: string; suppliers: Supplier[]; onDone: () => void }) {
  const [supplier, setSupplier] = useState(suppliers[0]?.code ?? "");
  // Suppliers arrive after the modal mounts; the dropdown shows the first one, so the state must match it.
  useEffect(() => { if (!supplier && suppliers[0]) setSupplier(suppliers[0].code); }, [suppliers, supplier]);
  const [amount, setAmount] = useState(""); const [when, setWhen] = useState(nowLocal()); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  // Which pocket the money left: the bank, or the Kora / Moolre balance (a MoMo payout from there to the supplier). Kora and
  // Moolre are read live on the Finance page, so choosing them only records where it went: nothing is taken off twice.
  // bank2 (8 Dec 2026): the second bank, where Paystack pays out from 8 Dec 2026 (Jude, 0557375894).
  const [paidFrom, setPaidFrom] = useState<"bank" | "bank2" | "kora_held" | "moolre_held">("bank");
  // How the money reached the supplier. Paystack (their checkout) adds the supplier's % charge; MoMo (sent by hand)
  // has no charge unless you type one.
  const [via, setVia] = useState<"paystack" | "momo">("paystack"); const [momoFee, setMomoFee] = useState("");
  const rate = suppliers.find((s) => s.code === supplier)?.fee_rate ?? 0;
  const fee = via === "paystack" ? Math.round(Number(amount || 0) * rate * 100) / 100 : Math.round(Number(momoFee || 0) * 100) / 100;
  const submit = async () => {
    if (!supplier || !(Number(amount) > 0)) return toast.error("Enter the amount of float the supplier credited.");
    // A MoMo charge may be 0 or left empty (owner, 8 Dec 2026: "we can record without charges").
    if (via === "momo" && momoFee.trim() !== "" && !(Number(momoFee) >= 0)) return toast.error("The MoMo charge must be a number (0 if there was none).");
    setBusy(true);
    const { error } = await rpc("finance_record_topup", { p_actor: actorId, p_supplier_code: supplier, p_amount: Number(amount), p_occurred_at: toIso(when), p_paid_from: paidFrom, p_fee: via === "paystack" ? null : fee, p_note: `${via === "momo" ? "via MoMo" : "via Paystack"}${note ? ` · ${note}` : ""}`, p_reference: null });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`Top-up recorded: ${formatGHS(Number(amount))} to ${supplier} from ${paidFrom === "kora_held" ? "Kora" : paidFrom === "moolre_held" ? "Moolre" : paidFrom === "bank2" ? "bank 2" : "the bank"}`); onDone(); onClose();
  };
  return (
    <Shell open={open} onClose={onClose} title="Record supplier top-up" onSubmit={submit} busy={busy} submitLabel="Record top-up">
      <Field label="Supplier"><select value={supplier} onChange={(e) => setSupplier(e.target.value)} className={inputCls}>{suppliers.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></Field>
      <Field label="Money came from"><div className="grid grid-cols-2 gap-2">{([["bank", "Bank"], ["bank2", "Bank 2"], ["kora_held", "Kora balance"], ["moolre_held", "Moolre balance"]] as const).map(([k, label]) => <button key={k} type="button" onClick={() => { setPaidFrom(k); if (k !== "bank" && k !== "bank2") setVia("momo"); }} className={`flex-1 rounded-xl border px-3 py-2 text-[13px] ${paidFrom === k ? "border-primary/40 bg-primary/[0.1] text-foreground" : "border-white/10 text-muted-foreground"}`}>{label}</button>)}</div></Field>
      <Field label="Paid via"><div className="flex gap-2">{(["paystack", "momo"] as const).map((v) => <button key={v} type="button" onClick={() => setVia(v)} className={`flex-1 rounded-xl border px-3 py-2 text-[13px] ${via === v ? "border-primary/40 bg-primary/[0.1] text-foreground" : "border-white/[0.1] text-muted-foreground"}`}>{v === "paystack" ? `Paystack · ${Math.round(rate * 100)}% charge` : "MoMo · charge as shown on the transfer"}</button>)}</div></Field>
      <Field label="Float credited (GH₵)" hint={via === "paystack" ? (amount ? `Charge ${Math.round(rate * 100)}% = ${formatGHS(fee)} · you paid ${formatGHS(Number(amount) + fee)}` : `The supplier's charge (${Math.round(rate * 100)}%) is added on top`) : (fee ? `MoMo charge ${formatGHS(fee)} · you paid ${formatGHS(Number(amount) + fee)}` : "Type the MoMo charge below, or leave it at 0")}><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="500" className={inputCls} /></Field>
      {via === "momo" && <Field label={paidFrom === "moolre_held" ? "Moolre fee (GH₵)" : "MoMo charge (GH₵)"} hint={paidFrom === "moolre_held" ? "The Moolre fee on the payout, e.g. 2 (0 if none)" : "The transfer fee MoMo took, e.g. 1.50 (0 if none)"}><input inputMode="decimal" value={momoFee} onChange={(e) => setMomoFee(e.target.value)} placeholder="1.50" className={inputCls} /></Field>}
      <Field label="When"><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={inputCls} /></Field>
      <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. MoMo ref 1234" className={inputCls} /></Field>
    </Shell>
  );
}

export function RecordPayoutModal({ open, onClose, actorId, onDone }: { open: boolean; onClose: () => void; actorId: string; onDone: () => void }) {
  const [net, setNet] = useState(""); const [gross, setGross] = useState(""); const [when, setWhen] = useState(nowLocal()); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(Number(net) > 0)) return toast.error("Enter the amount that landed in the bank.");
    setBusy(true);
    const { error } = await rpc("finance_record_payout", { p_actor: actorId, p_net: Number(net), p_occurred_at: toIso(when), p_reference: null, p_gross: gross ? Number(gross) : null, p_note: note || null, p_source: "manual" });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Payout recorded. If Paystack later reports it, this entry is replaced automatically."); onDone(); onClose();
  };
  return (
    <Shell open={open} onClose={onClose} title="Record Paystack payout" onSubmit={submit} busy={busy} submitLabel="Record payout">
      <p className="text-[12.5px] text-muted-foreground">Payouts are picked up from Paystack automatically every 4 hours. Use this only if that has stopped working.</p>
      <Field label="Amount received in bank (GH₵)"><input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} placeholder="422.28" className={inputCls} /></Field>
      <Field label="Gross before Paystack fees (optional)" hint="Leave blank if unknown; fees will show as 0 until Paystack confirms"><input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} placeholder="431.08" className={inputCls} /></Field>
      <Field label="When"><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={inputCls} /></Field>
      <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
    </Shell>
  );
}

export function RecordPartnerCapitalModal({ open, onClose, actorId, onDone }: { open: boolean; onClose: () => void; actorId: string; onDone: () => void }) {
  const [amount, setAmount] = useState(""); const [when, setWhen] = useState(nowLocal()); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(Number(amount) > 0)) return toast.error("Enter the amount put in.");
    setBusy(true);
    const { error } = await rpc("finance_record_partner_capital", { p_actor: actorId, p_amount: Number(amount), p_occurred_at: toIso(when), p_note: note || null });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Partner money recorded. Master balance goes up by this amount."); onDone(); onClose();
  };
  return (
    <Shell open={open} onClose={onClose} title="Partner put in money" onSubmit={submit} busy={busy} submitLabel="Record">
      <p className="text-[12.5px] text-muted-foreground">Fresh money from a partner's own pocket into the business — not a top-up. It raises the master balance; a top-up afterwards lowers it again.</p>
      <p className="text-[12.5px] font-medium text-amber">This is capital: it is taken off profit. Money that is already the business's (sent from Kora to the master balance) is not capital: use "Move from Kora" instead.</p>
      <Field label="Amount (GH₵)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1000" className={inputCls} /></Field>
      <Field label="When"><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={inputCls} /></Field>
      <Field label="Note (optional)" hint="who put it in, for the record"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
    </Shell>
  );
}

export function RecordExpenseModal({ open, onClose, actorId, onDone }: { open: boolean; onClose: () => void; actorId: string; onDone: () => void }) {
  const [amount, setAmount] = useState(""); const [when, setWhen] = useState(nowLocal()); const [paidFrom, setPaidFrom] = useState("bank"); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!(Number(amount) > 0) || !note.trim()) return toast.error("Enter the amount and what it was for.");
    setBusy(true);
    const { error } = await rpc("finance_record_expense", { p_actor: actorId, p_amount: Number(amount), p_occurred_at: toIso(when), p_note: note.trim(), p_paid_from: paidFrom });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Expense recorded."); onDone(); onClose();
  };
  return (
    <Shell open={open} onClose={onClose} title="Record an expense" onSubmit={submit} busy={busy} submitLabel="Record expense">
      <Field label="Amount (GH₵)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} /></Field>
      <Field label="What for"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Domain renewal, SMS credits…" className={inputCls} /></Field>
      <Field label="When"><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={inputCls} /></Field>
      <PaidFrom value={paidFrom} onChange={setPaidFrom} />
    </Shell>
  );
}

export interface TopupCandidate { id: string; supplier_code: string; supplier_name: string; amount: number; balance_before: number; balance_after: number; detected_at: string; fee_rate: number }

export function ConfirmTopupModal({ open, onClose, actorId, candidate, onDone }: { open: boolean; onClose: () => void; actorId: string; candidate: TopupCandidate | null; onDone: () => void }) {
  const [amount, setAmount] = useState(""); const [paidFrom, setPaidFrom] = useState("outside_funding"); const [busy, setBusy] = useState(false);
  if (!candidate) return null;
  const amt = amount === "" ? candidate.amount : Number(amount);
  const fee = Math.round(amt * candidate.fee_rate * 100) / 100;
  const confirm = async () => {
    setBusy(true);
    const { error } = await rpc("finance_confirm_topup", { p_actor: actorId, p_candidate: candidate.id, p_amount: amount === "" ? null : Number(amount), p_paid_from: paidFrom, p_note: null });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`Top-up confirmed: ${formatGHS(amt)} to ${candidate.supplier_name}`); onDone(); onClose();
  };
  const dismiss = async () => {
    setBusy(true);
    const { error } = await rpc("finance_dismiss_topup", { p_actor: actorId, p_candidate: candidate.id, p_note: "Not a top-up" });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Dismissed."); onDone(); onClose();
  };
  return (
    <Modal open={open} onClose={onClose} label="Confirm detected top-up">
      <div className="w-[min(92vw,420px)] p-5">
        <h2 className="text-[17px] font-semibold text-foreground">Top-up detected</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">{candidate.supplier_name} balance went from {formatGHS(candidate.balance_before)} to {formatGHS(candidate.balance_after)}.</p>
        <div className="mt-4 space-y-3">
          <Field label="Float credited (GH₵)" hint={`Charge ${Math.round(candidate.fee_rate * 100)}% = ${formatGHS(fee)} · you paid ${formatGHS(amt + fee)}`}><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(candidate.amount)} className={inputCls} /></Field>
          <PaidFrom value={paidFrom} onChange={setPaidFrom} />
        </div>
        <div className="mt-5 flex items-center justify-between gap-2">
          <Button variant="quiet" onClick={dismiss} disabled={busy}>Not a top-up</Button>
          <div className="flex gap-2"><Button variant="quiet" onClick={onClose} disabled={busy}>Later</Button><Button onClick={confirm} disabled={busy}>{busy ? "Saving…" : "Confirm"}</Button></div>
        </div>
      </div>
    </Modal>
  );
}

export function ReverseEntryModal({ open, onClose, actorId, entry, onDone }: { open: boolean; onClose: () => void; actorId: string; entry: { id: string; kind: string; amount: number; reference: string | null } | null; onDone: () => void }) {
  const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  if (!entry) return null;
  const submit = async () => {
    if (!note.trim()) return toast.error("Say why this entry is being reversed.");
    setBusy(true);
    const { error } = await rpc("finance_reverse", { p_actor: actorId, p_entry_id: entry.id, p_note: note.trim() });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Entry reversed."); onDone(); onClose();
  };
  return (
    <Shell open={open} onClose={onClose} title="Reverse this entry" onSubmit={submit} busy={busy} submitLabel="Reverse">
      <p className="text-[13px] text-muted-foreground">{entry.kind.replace(/_/g, " ")} · {formatGHS(entry.amount)}{entry.reference ? ` · ${entry.reference}` : ""}. Nothing is deleted — an opposite entry is added and both stay in the ledger.</p>
      <Field label="Reason"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Recorded twice / wrong amount…" className={inputCls} /></Field>
    </Shell>
  );
}
