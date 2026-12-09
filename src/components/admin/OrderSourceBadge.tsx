import { Code2, Globe, Store, UserRound } from "lucide-react";
import { orderSource, type OrderSourceInput, type OrderSourceKind } from "@/lib/orderSource";

const LOOK: Record<OrderSourceKind, { icon: typeof Globe; box: string; dot: string }> = {
  site: { icon: Globe, box: "border-emerald-600/25 bg-emerald-500/[0.07]", dot: "bg-emerald-600 text-white" },
  store: { icon: Store, box: "border-amber-500/35 bg-amber-400/[0.10]", dot: "bg-amber-500 text-white" },
  own: { icon: UserRound, box: "border-violet-500/30 bg-violet-500/[0.07]", dot: "bg-violet-600 text-white" },
  api: { icon: Code2, box: "border-sky-500/30 bg-sky-500/[0.07]", dot: "bg-sky-600 text-white" },
};

/** "Bought on": our site, an agent's store, an agent's own buy, or the API (lib/orderSource). */
export default function OrderSourceBadge({ order }: { order: OrderSourceInput }) {
  const s = orderSource(order);
  const look = LOOK[s.kind];
  const Icon = look.icon;
  return (
    <div className={`mt-3 flex items-center gap-3 rounded-xl border px-3 py-2.5 ${look.box}`}>
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${look.dot}`}><Icon size={17} strokeWidth={2.2} /></span>
      <div className="min-w-0">
        <p className="text-[11px] text-faint-foreground">Bought on</p>
        <p className="text-[14px] font-semibold leading-tight text-foreground">{s.title}</p>
        <p className="mt-0.5 truncate text-[12px] text-muted-foreground">{s.detail}</p>
      </div>
    </div>
  );
}
