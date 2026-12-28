import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { NETWORKS, type NetworkId } from "@/data/bundles";
import { useLiveBundles, type LiveBundle } from "@/hooks/useLiveBundles";
import { useFlows } from "@/store/flows";
import { formatGHS } from "@/lib/format";
import { PauseCircle } from "lucide-react";
import { MtnBoardNote } from "@/components/shop/MtnPaused";
import { useMtnMaintenance } from "@/hooks/useMtnPaused";

/**
 * The hero's right-hand side: today's prices, one network at a time, every row
 * a real product you can buy with one tap. Seeded from the build-time catalogue
 * snapshot (so the pre-rendered HTML already carries prices and hydration
 * matches), then replaced by the live catalogue.
 * A network that is paused (every one of its bundles paused in the live catalogue; 29 Nov 2026, owner: MTN was paused
 * and a tap on its rows opened a sheet that loaded for ever) shows why at the top of its list, offers the networks
 * that are selling, and its rows are greyed and cannot be tapped. Nothing says "paused" before the live catalogue
 * has answered, because the snapshot rows only count as paused until then.
 */

const NETWORK_PATH: Record<NetworkId, string> = {
  mtn: "/mtn-data-bundles",
  telecel: "/telecel-data-bundles",
  at: "/airteltigo-data-bundles",
};

const NETWORK_CLASS: Record<NetworkId, string> = { mtn: "net-mtn", telecel: "net-telecel", at: "net-at" };

const byCapacity = (a: LiveBundle, b: LiveBundle) => a.capacityGb - b.capacityGb || a.price - b.price;

export default function PriceBoard({ onNetwork }: { onNetwork?: (network: string) => void } = {}) {
  const { byNetwork, ready } = useLiveBundles();
  const { openBuyData } = useFlows();
  const mtnNotice = useMtnMaintenance();
  const [networkId, setNetworkId] = useState<NetworkId>("mtn");
  const network = NETWORKS.find((n) => n.id === networkId) ?? NETWORKS[0];
  // The network in view, for whoever shows something about it beside the board (the latest delivery on the home page).
  useEffect(() => { onNetwork?.(network.name); }, [network.name, onNetwork]);
  const all = [...(byNetwork[networkId] ?? [])].sort(byCapacity);
  const rows = all;
  const paused = ready && rows.length > 0 && rows.every((b) => b.paused);
  const reason = rows.find((b) => b.pauseReason)?.pauseReason ?? null;
  const selling = ready ? NETWORKS.filter((n) => n.id !== networkId && (byNetwork[n.id] ?? []).some((b) => !b.paused)) : [];

  return (
    <div className={`board ${NETWORK_CLASS[networkId]}`}>
      <div className="board-tabs" role="tablist" aria-label="Network">
        {NETWORKS.map((n) => (
          <button
            key={n.id}
            type="button"
            role="tab"
            id={`board-tab-${n.id}`}
            aria-selected={n.id === networkId}
            aria-controls="board-panel"
            className={`board-tab ${NETWORK_CLASS[n.id]}`}
            onClick={() => setNetworkId(n.id)}
          >
            <span className="dot" aria-hidden="true" />
            {n.name}
          </button>
        ))}
      </div>

      <div id="board-panel" role="tabpanel" aria-labelledby={`board-tab-${networkId}`} className="board-panel">
        {rows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted-foreground">
            {network.name} bundles are off the board right now.{" "}
            <Link to="/prices" className="font-semibold text-foreground underline underline-offset-4">See all prices</Link>
          </p>
        ) : (<>
          {paused && networkId === "mtn" && mtnNotice && (
            <MtnBoardNote>
              {selling.length > 0 && <p className="board-paused__alt">
                <span>You can still buy</span>
                {selling.map((n) => <button key={n.id} type="button" className={`board-paused__go ${NETWORK_CLASS[n.id]}`} onClick={() => setNetworkId(n.id)}><span className="dot" aria-hidden="true" />{n.name}</button>)}
              </p>}
            </MtnBoardNote>
          )}
          {paused && !(networkId === "mtn" && mtnNotice) && (
            <div className="board-paused" role="status">
              <PauseCircle size={20} className="board-paused__icon" aria-hidden="true" />
              <div className="min-w-0">
                <p className="board-paused__title">{network.name} bundles are paused for now</p>
                <p className="board-paused__why">{reason && reason !== "Checking availability…" ? reason : "Please check back soon."}</p>
                {selling.length > 0 && <p className="board-paused__alt">
                  <span>You can still buy</span>
                  {selling.map((n) => <button key={n.id} type="button" className={`board-paused__go ${NETWORK_CLASS[n.id]}`} onClick={() => setNetworkId(n.id)}><span className="dot" aria-hidden="true" />{n.name}</button>)}
                </p>}
              </div>
            </div>
          )}
          {rows.map((b, i) => {
            const off = ready && b.paused;
            return (
              <button
                key={b.productCode}
                type="button"
                className="board-row"
                data-paused={off ? "" : undefined}
                disabled={off}
                style={{ "--i": i } as CSSProperties}
                onClick={() => openBuyData({ kind: "bundle", networkId, productCode: b.productCode })}
                aria-label={off ? `${network.name} ${b.size}, paused` : `Buy ${network.name} ${b.size} for ${formatGHS(b.price)}`}
              >
                <span>
                  <span className="board-size">{b.size}</span>
                  <span className="board-meta block">{network.name}{b.validity ? ` · ${b.validity}` : ""}{off ? " · Paused" : ""}</span>
                </span>
                <span className="board-price"><small>GH₵</small>{b.price.toFixed(2)}</span>
              </button>
            );
          })}
        </>)}
      </div>

      <div className="board-foot">
        <Link to="/cheap-data-bundles-ghana" className="font-semibold text-foreground underline-offset-4 hover:underline">Cheapest data per GB</Link>
        <Link to={NETWORK_PATH[networkId]} className="font-semibold text-foreground underline-offset-4 hover:underline">
          About {network.name} bundles
        </Link>
      </div>
    </div>
  );
}
