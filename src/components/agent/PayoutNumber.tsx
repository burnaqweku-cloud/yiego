import { useState } from "react";
import { Pencil, Wallet } from "lucide-react";
import { toast } from "sonner";
import { p1, useAgent } from "@/components/agent/AgentShell";
import { NUMBER_NETWORK_LABEL, networkForNumber, type NumberNetworkId } from "@/lib/numberNetwork";

/* Where an agent's earnings are paid (owner, 21 Nov 2026: an agent changed her SIM and only managed to change her
   WhatsApp number; "make it possible for agents to be able to change their payment number"). One card, used on the
   Earnings page (next to Withdraw) and under Store. The number is typed twice, its network is shown, and
   phase1.agent_set_payout_number checks it again, moves a waiting withdrawal to it and tells the agent's phones.
   The agent also says which network the MoMo number is on (owner, 9 Dec 2026: a Telecel MoMo number was paid as MTN
   and the money never arrived). The prefix can't be trusted for this because ported numbers keep their old prefix,
   so nothing is preselected. Agents who saved a number before this are asked once, in this card. */

export const PAYOUT_NETWORKS: NumberNetworkId[] = ["mtn", "telecel", "at"];

export function payoutNetwork(value: string | null | undefined): NumberNetworkId | null {
  return value === "mtn" || value === "telecel" || value === "at" ? value : null;
}

export function payoutDigits(text: string): string {
  const d = text.replace(/\D/g, "");
  if (/^233\d{9}$/.test(d)) return `0${d.slice(3)}`;
  if (/^\d{9}$/.test(d)) return `0${d}`;
  return d;
}

/** What is wrong with the form, or null when it can be saved. */
export function payoutFormProblem(number: string, again: string, name: string, network: NumberNetworkId | null): string | null {
  const n = payoutDigits(number);
  if (!/^0\d{9}$/.test(n)) return "Enter a 10-digit MoMo number, e.g. 0241234567.";
  if (!networkForNumber(n)) return "That number is not on MTN, Telecel or AirtelTigo.";
  if (payoutDigits(again) !== n) return "The two numbers are not the same.";
  if (!network) return "Select the network of this MoMo number.";
  if (name.trim().length < 3) return "Enter the name on the MoMo account.";
  return null;
}

export function payoutErrorText(message: string): string {
  if (message.includes("bad_momo_number")) return "That MoMo number is not right. Check it and try again.";
  if (message.includes("bad_momo_name")) return "Enter the name on the MoMo account.";
  if (message.includes("bad_momo_network")) return "Select the network of your MoMo number.";
  if (message.includes("too_many_changes")) return "You have changed your payout number too many times today. Try again tomorrow or contact support.";
  return "Could not save. Try again.";
}

function NetworkPick({ value, onChange }: { value: NumberNetworkId | null; onChange: (id: NumberNetworkId) => void }) {
  return (
    <div role="radiogroup" aria-label="MoMo network" className="grid grid-cols-3 gap-2">
      {PAYOUT_NETWORKS.map((id) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)}
          className={`rounded-xl border px-2 py-2.5 text-[13px] font-semibold transition-colors ${value === id ? "border-primary bg-primary/15 text-foreground" : "border-white/[0.14] text-muted-foreground"}`}>
          {NUMBER_NETWORK_LABEL[id]}
        </button>
      ))}
    </div>
  );
}

export default function PayoutNumber({ compact = false }: { compact?: boolean }) {
  const { agent, payouts, reload } = useAgent();
  const has = Boolean(agent.momo_number);
  const saved = payoutNetwork(agent.momo_network);
  const askNetwork = has && !saved;
  const [open, setOpen] = useState(!has);
  const [number, setNumber] = useState(""); const [again, setAgain] = useState(""); const [name, setName] = useState(agent.momo_name ?? "");
  const [network, setNetwork] = useState<NumberNetworkId | null>(null);
  const [pick, setPick] = useState<NumberNetworkId | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = payoutFormProblem(number, again, name, network);
  const waiting = payouts.filter((p) => p.status === "requested" || p.status === "approved").length;

  const save = async () => {
    if (problem || !network) { toast.error(problem ?? "Select the network of this MoMo number."); return; }
    const n = payoutDigits(number);
    const net = NUMBER_NETWORK_LABEL[network];
    if (!window.confirm(`Pay your earnings to ${n} (${net} MoMo, ${name.trim()}) from now on?${waiting ? " Your waiting withdrawal will go there too." : ""}`)) return;
    setBusy(true);
    const { error } = await p1().rpc("agent_set_payout_number", { p_number: n, p_name: name.trim(), p_network: network });
    setBusy(false);
    if (error) { toast.error(payoutErrorText(String(error.message))); return; }
    toast.success(`Saved. We'll pay your earnings to ${n} (${net} MoMo).`);
    setNumber(""); setAgain(""); setNetwork(null); setOpen(false); void reload();
  };

  const saveNetwork = async () => {
    if (!pick) { toast.error("Select the network of your MoMo number."); return; }
    setBusy(true);
    const { error } = await p1().rpc("agent_set_payout_network", { p_network: pick });
    setBusy(false);
    if (error) { toast.error(payoutErrorText(String(error.message))); return; }
    toast.success(`Saved. We'll pay your earnings to ${agent.momo_number} (${NUMBER_NETWORK_LABEL[pick]} MoMo).`);
    setPick(null); void reload();
  };

  return (
    <div id="payout-number" className={compact ? "" : "onyx-panel rounded-2xl p-4"}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[13.5px] font-semibold text-foreground"><Wallet size={15} className="text-primary-glow" />We pay your earnings to</p>
          {has ? (
            <p className="mt-1 text-[15px] font-semibold tabular-nums text-foreground">{agent.momo_number}<span className="ml-1.5 text-[12px] font-normal text-muted-foreground">{saved ? `${NUMBER_NETWORK_LABEL[saved]} MoMo` : "MoMo"}{agent.momo_name ? ` · ${agent.momo_name}` : ""}</span></p>
          ) : (
            <p className="mt-1 text-[12.5px] text-muted-foreground">No MoMo number yet. Add one so you can withdraw.</p>
          )}
        </div>
        {has && !open && <button type="button" onClick={() => setOpen(true)} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/[0.14] px-3 py-1.5 text-[12.5px] font-semibold text-foreground"><Pencil size={13} />Change</button>}
      </div>
      {askNetwork && !open && (
        <div className="mt-3 rounded-xl border border-amber/40 bg-amber/10 p-3">
          <p className="text-[13.5px] font-semibold text-foreground">Select your MoMo number network</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">Which network is {agent.momo_number} on? We send your money on that network.</p>
          <div className="mt-2.5"><NetworkPick value={pick} onChange={setPick} /></div>
          <div className="mt-2.5 flex justify-end">
            <button type="button" disabled={busy || !pick} onClick={() => void saveNetwork()} className="onyx-btn-primary px-5 py-2.5 text-[13.5px] disabled:opacity-50">{busy ? "Saving…" : "Save network"}</button>
          </div>
        </div>
      )}
      {open && (
        <div className="mt-3 space-y-2.5">
          <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">{has ? "New MoMo number" : "MoMo number"}</span>
            <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="tel" autoComplete="off" placeholder="0241234567" className="onyx-field w-full" />
          </label>
          <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">Type the number again</span>
            <input value={again} onChange={(e) => setAgain(e.target.value)} inputMode="tel" autoComplete="off" placeholder="0241234567" className="onyx-field w-full" onPaste={(e) => e.preventDefault()} />
          </label>
          <div><span className="mb-1 block text-[12px] text-muted-foreground">Network of this MoMo number</span>
            <NetworkPick value={network} onChange={setNetwork} />
          </div>
          <label className="block"><span className="mb-1 block text-[12px] text-muted-foreground">Name on the MoMo account</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="As it shows when someone sends you money" className="onyx-field w-full" />
          </label>
          {waiting > 0 && <p className="text-[11.5px] text-faint-foreground">Your waiting withdrawal will be paid to the new number.</p>}
          <div className="flex justify-end gap-2">
            {has && <button type="button" onClick={() => { setOpen(false); setNumber(""); setAgain(""); setNetwork(null); setName(agent.momo_name ?? ""); }} className="rounded-full px-4 py-2 text-[13px] font-semibold text-muted-foreground">Cancel</button>}
            <button type="button" disabled={busy || Boolean(problem)} onClick={() => void save()} className="onyx-btn-primary px-5 py-2.5 text-[13.5px] disabled:opacity-50">{busy ? "Saving…" : "Save number"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
