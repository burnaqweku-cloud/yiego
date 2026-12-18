import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { cleanNumber, fixErrorText, numberReady } from "@/lib/fixNumber";

/* "Wrong number" box (18 Dec 2026, owner): the person who placed a paid order that is held because the number is not
   on the network bought types the right number, and the order is sent at once. phase1.order_fix_recipient decides
   everything (only the order's own account, or a guest with the checkout email; only to a number on the order's
   network). Used in the agent dashboard for the agent's OWN buys and on a store's Track page for the store's
   customers; it names no one and uses only classes both looks style. */

type Rpc = { schema: (s: string) => { rpc: (f: string, a: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> } };

export default function FixNumberBox({ reference, recipient, network, identity, signedIn, onFixed }: {
  reference: string; recipient: string; network: string | null; identity: "account" | "email"; signedIn: boolean; onFixed: () => void;
}) {
  const [phone, setPhone] = useState(""); const [email, setEmail] = useState(""); const [busy, setBusy] = useState(false);
  const net = network ?? "the network you chose";
  const needsSignIn = identity === "account" && !signedIn;
  const ready = numberReady(phone) && !busy && !needsSignIn && (identity === "account" || email.trim().length > 3);

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    const { error } = await (supabase as unknown as Rpc).schema("phase1").rpc("order_fix_recipient", { p_reference: reference, p_phone: phone, p_email: identity === "email" ? email.trim() : null });
    setBusy(false);
    if (error) { toast.error(fixErrorText(error.message)); return; }
    toast.success(`Number changed to ${phone}. The bundle is being sent now.`);
    setPhone(""); onFixed();
  };

  return (
    <div className="rounded-2xl border border-amber/40 bg-amber/10 p-3.5 text-left">
      <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-amber"><AlertTriangle size={14} />Wrong number</p>
      <p className="mt-1.5 text-[13px] leading-5 text-foreground"><b>{recipient}</b> isn't on {net}, so this bundle hasn't been sent. Type the right {network ?? ""} number and it goes straight away.</p>
      <div className="mt-2.5 space-y-2">
        <input value={phone} onChange={(e) => setPhone(cleanNumber(e.target.value))} inputMode="numeric" autoComplete="tel" placeholder={`Right ${network ?? ""} number`.replace(/\s+/g, " ")} aria-label="Right number" className="onyx-field w-full" />
        {identity === "email" && <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoCapitalize="none" placeholder="Email you paid with" aria-label="Email you paid with" className="onyx-field w-full" />}
        {needsSignIn && <p className="text-[12px] text-muted-foreground">Sign in with the account you ordered with to change the number.</p>}
        <button type="button" disabled={!ready} onClick={() => void send()} className="onyx-btn-primary w-full py-2.5 text-[13.5px] disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Sending…" : "Send to this number"}</button>
      </div>
      <p className="mt-2 text-[11.5px] leading-4 text-muted-foreground">Check it carefully. Once a bundle is delivered it can't be reversed.</p>
    </div>
  );
}
