import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { RotateCw, Search, X } from "lucide-react";
import { NETWORKS, type Network, type NetworkId } from "@/data/bundles";
import { formatGHS } from "@/lib/format";
import { loadPhase1Products, type Phase1Product } from "@/lib/phase1-api";
import snapshot from "@/data/catalog.snapshot.json";
import { useFlows } from "@/store/flows";
import { useReveal } from "@/hooks/useReveal";
import { cn } from "@/lib/utils";
import { useLatestFeed, useLiveSpeeds } from "@/hooks/useLatestDelivery";
import { speedLine } from "@/lib/deliveryRange";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { reportClientError } from "@/lib/client-errors";
import { CircleHelp, Info } from "lucide-react";
import { Link } from "react-router-dom";
import MtnCheckField from "@/components/mtn/MtnCheckField";
import MtnCheckInfoSheet from "@/components/mtn/MtnCheckInfoSheet";
import { useAuth } from "@/store/auth-context";
import { usePromoPrices } from "@/lib/promotions";
import { MtnPausedPanel } from "@/components/shop/MtnPaused";
import { mtnAllPaused, useMtnMaintenance } from "@/hooks/useMtnPaused";

/**
 * The shop floor: every live bundle, on the page itself.
 *
 * The shop sells the catalogue at the catalogue prices and each order routes
 * behind the scenes to the network's supplier. The shopper never sees or
 * chooses a supplier.
 *
 * With no filter on, bundles are grouped by network in catalogue order — MTN
 * first — rather than interleaved by price, so a shopper who came for one
 * network never has to hunt. Every bundle a network sells is on screen —
 * nothing hides behind a "see all", so nobody mistakes the catalogue for a
 * short one.
 *
 * Tapping a card opens the existing BuyDataFlow on the recipient step with
 * the bundle already chosen.
 */

type Filter = "all" | NetworkId;
type LoadState = "loading" | "ready" | "error";

interface Row {
  id: string;
  /** app_product_code — what the order is actually placed against. */
  code: string;
  network: Network;
  size: string;
  validity: string | null;
  price: number;
  /** Lowercased and space-stripped so "5gb" matches "5 GB". */
  haystack: string;
  /** Why it can't be bought right now (paused bundle), or null. */
  unavailable: string | null;
}

/** Same mapping the buy flow uses — the network lives in the product code. */
const CODE_PREFIX: Record<NetworkId, string> = { mtn: "mtn", telecel: "tel", at: "at" };

function networkForCode(code: string | null): Network | null {
  if (!code) return null;
  return NETWORKS.find((n) => code.startsWith(CODE_PREFIX[n.id])) ?? null;
}

/** Catalogue names read "MTN — 5GB"; the part after the dash is the headline. */
function toRowFromProduct(product: Phase1Product): Row | null {
  const network = networkForCode(product.app_product_code);
  if (!network) return null;
  const size = product.name.replace(/^.*?—\s*/, "").trim() || product.name;
  return {
    id: product.id,
    code: product.app_product_code ?? product.id,
    network,
    size,
    validity: product.validity,
    price: Number(product.customer_price),
    haystack: `${size} ${network.name}`.toLowerCase().replace(/\s+/g, ""),
    unavailable: product.is_paused ? (product.pause_reason || "Unavailable at the moment. Please try again later.") : null,
  };
}

/** The catalogue stores "Supplier terms" when the network decides the window
 *  itself. That is true of every row today, so it is said once under the grid
 *  rather than on every card. */
function statedValidity(validity: string | null): string | null {
  if (!validity || validity.toLowerCase() === "supplier terms") return null;
  return /no expiry|non.?expiry/i.test(validity) ? "No expiry" : `Valid ${validity}`;
}

/* ── Card ────────────────────────────────────────────────────────── */

function BundleCard({ row, onBuy }: { row: Row; onBuy: () => void }) {
  const validity = statedValidity(row.validity);
  // A paused bundle (admin pause, e.g. supplier out of balance) can't be opened: it says why instead.
  const off = row.unavailable;
  return (
    <button
      type="button"
      onClick={off ? undefined : onBuy}
      disabled={Boolean(off)}
      className={cn("mk-bundle group min-h-[112px] !p-4 sm:min-h-[124px] sm:!p-5", off && "cursor-not-allowed opacity-50")}
      aria-label={off ? `${row.network.name} ${row.size}: ${off}` : `Buy ${row.network.name} ${row.size} for ${formatGHS(row.price)}`}
      title={off ?? undefined}
    >
      <span
        className={cn(
          "yg-size block break-words leading-[1.02]",
          row.size.length > 9 ? "text-[19px] sm:text-[21px]" : "text-[28px] sm:text-[32px]",
        )}
      >
        {row.size}
      </span>
      {(off || validity) && (
        <span className="mt-1.5 block text-[12px] font-semibold leading-4 text-muted-foreground sm:text-[12.5px]">
          {off ?? validity}
        </span>
      )}

      <span className="mt-auto flex items-center justify-between gap-2 pt-4">
        <span className="yg-price text-[16.5px] sm:text-[18px]">{formatGHS(row.price)}</span>
        {off ? <span className="yg-buy" data-off="">Unavailable</span> : <span className="yg-buy">Buy</span>}
      </span>
    </button>
  );
}

/* ── Grid ────────────────────────────────────────────────────────── */

const GRID = "grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4";

/** Its own component so the reveal observer attaches when the grid actually
 *  mounts — i.e. after the catalogue lands, not before it exists. The reveal
 *  sits on the container, never on individual cards: cards come and go with
 *  the filter, and a card that is never observed would stay invisible. */
function BundleGrid({ rows, onBuy }: { rows: Row[]; onBuy: (row: Row) => void }) {
  const ref = useReveal<HTMLDivElement>();
  return (
    <div ref={ref} data-reveal className={GRID}>
      {rows.map((row) => (
        <BundleCard key={row.id} row={row} onBuy={() => onBuy(row)} />
      ))}
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className={GRID} aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="mk-bundle !p-4 sm:!p-5">
          <span className="mk-skeleton h-6 w-[58px] rounded-full" />
          <span className="mk-skeleton mt-4 h-7 w-[62%]" />
          <span className="mk-skeleton mt-2 h-3 w-[46%]" />
          <span className="mt-auto flex items-center justify-between border-t border-white/[0.07] pt-4">
            <span className="mk-skeleton h-4 w-[66px]" />
            <span className="mk-skeleton h-4 w-[26px]" />
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── Section ─────────────────────────────────────────────────────── */

export default function BundleCatalogue({ onNetwork }: { onNetwork?: (network: string) => void } = {}) {
  const speeds = useLiveSpeeds();
  // While MTN is slow the line gives the same range as the shop band (lib/deliveryRange, owner 19 Nov 2026).
  const latestFeed = useLatestFeed();
  const mtnLine = speedLine("MTN", speeds.MTN, latestFeed.all.MTN);
  const { isAdmin } = useAdminAccess(); // the error detail is for the team, not customers
  const [checkInfoOpen, setCheckInfoOpen] = useState(false);
  const { openBuyData } = useFlows();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);

  // Bundles and prices come straight from the catalogue; each order routes to
  // the network's supplier behind the scenes. The build-time snapshot is the first render (pre-rendered HTML
  // included), so the grid is never empty; the live catalogue replaces it as soon as it arrives.
  const [products, setProducts] = useState<Phase1Product[]>(() => (snapshot.products as Phase1Product[]).map(p => ({ ...p, is_paused: true, pause_reason: "Checking availability…" })));
  const [productsState, setProductsState] = useState<LoadState>("ready");
  const [productsError, setProductsError] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    setProductsState((st) => (st === "error" ? "loading" : st));
    // A slow or dropped request shouldn't show the "not loading" card straight away:
    // try three times (0s, 2s, 5s) before giving up.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tryLoad = (n: number) => {
      void loadPhase1Products().then((result) => {
        if (!mounted) return;
        const ok = !result.error && result.data.length > 0;
        if (ok) { setProducts(result.data); setProductsState("ready"); setProductsError(null); return; }
        if (n < 2) { timer = setTimeout(() => tryLoad(n + 1), n === 0 ? 2000 : 5000); return; }
        reportClientError("products", result.error ?? "No bundles were returned.", { attempts: 3 });
        // The snapshot keeps selling; the "not loading" card is only for an empty grid.
        setProducts((have) => { if (have.length) return have; setProductsState("error"); setProductsError(result.error ?? "No bundles were returned."); return result.data; });
      });
    };
    tryLoad(0);
    return () => { mounted = false; if (timer) clearTimeout(timer); };
  }, [attempt]);

  const state: LoadState = productsState;
  // The snapshot starts every bundle as "Checking availability…"; only the live list can say MTN is off.
  const mtnOff = useMemo(() => !products.some((p) => p.pause_reason === "Checking availability…") && mtnAllPaused(products), [products]);
  const mtnNotice = useMtnMaintenance();

  // Promotion link visitors see the promotion price as the bundle price, nothing else changes.
  const { user } = useAuth();
  const promoPrices = usePromoPrices(user?.id ?? null);
  const rows = useMemo(() => products.map(toRowFromProduct).filter((row): row is Row => row !== null)
    .map((row) => (promoPrices[row.id] != null ? { ...row, price: promoPrices[row.id] } : row)), [products, promoPrices]);

  const term = query.trim().toLowerCase().replace(/\s+/g, "");
  const matching = useMemo(
    () => rows.filter((row) => term === "" || row.haystack.includes(term)),
    [rows, term],
  );

  /** One bucket per network, each cheapest-first, in catalogue order. */
  const groups = useMemo(
    () =>
      NETWORKS.map((network) => ({
        network,
        rows: matching
          .filter((row) => row.network.id === network.id)
          .sort((a, b) => a.price - b.price),
      })).filter((group) => group.rows.length > 0),
    [matching],
  );

  const visibleGroups = filter === "all" ? groups : groups.filter((g) => g.network.id === filter);
  const total = visibleGroups.reduce((sum, g) => sum + g.rows.length, 0);

  const counts = useMemo(() => {
    const map = new Map<Filter, number>([["all", rows.length]]);
    for (const network of NETWORKS) {
      map.set(network.id, rows.filter((row) => row.network.id === network.id).length);
    }
    return map;
  }, [rows]);

  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: "All" },
    ...NETWORKS.map((n) => ({ id: n.id as Filter, label: n.name })),
  ];

  const latestFor = filter === "all" ? "MTN" : NETWORKS.find((n) => n.id === filter)?.name ?? "MTN";
  useEffect(() => { onNetwork?.(latestFor); }, [latestFor, onNetwork]);

  const buy = (row: Row) =>
    row.unavailable ? undefined : openBuyData({ kind: "bundle", networkId: row.network.id, productCode: row.code });

  return (
    <section aria-labelledby="catalogue-title" className="scroll-mt-24" id="bundles">
      {/* Network tabs first: the first thing on the page is the thing to choose. Search is the small tool beside them. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="yg-seg" role="tablist" aria-label="Network">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => setFilter(f.id)}
              title={`${counts.get(f.id) ?? 0} bundles`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {state === "ready" && (
          <label className="onyx-search flex w-full shrink-0 items-center gap-2.5 !py-2 sm:w-[220px]">
            <Search size={15} className="shrink-0 text-faint-foreground" aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search 5GB…"
              aria-label="Search bundles"
              className="w-full min-w-0 bg-transparent text-[16px] tracking-tight text-foreground outline-none placeholder:text-faint-foreground sm:text-[14px]"
            />
            {query && (
              <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="shrink-0 text-faint-foreground transition-colors hover:text-foreground">
                <X size={15} />
              </button>
            )}
          </label>
        )}
      </div>

      <div className="mt-6">
        {state === "loading" && (
          <>
            <p className="sr-only" role="status">
              Loading live bundle prices.
            </p>
            <SkeletonGrid />
          </>
        )}

        {state === "error" && (
          <div className="mk-card flex flex-col items-start gap-5 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-7">
            <div className="max-w-[52ch]">
              <h3 className="font-display text-[16px] font-semibold tracking-tight text-foreground">
                Bundles are not loading right now
              </h3>
              <p className="mt-1.5 text-[13.5px] leading-6 text-muted-foreground">
                This is usually a brief network hiccup. Nothing has been charged — try again in a moment.
              </p>
              {isAdmin && productsError && <p className="mt-2 break-words text-[11.5px] leading-5 text-faint-foreground">Details: {productsError}</p>}
            </div>
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="onyx-btn-ghost w-full shrink-0 sm:w-auto"
            >
              <RotateCw size={16} />
              Try again
            </button>
          </div>
        )}

        {state === "ready" && total === 0 && (
          <div className="rounded-[22px] border border-white/[0.07] bg-white/[0.02] px-6 py-12 text-center">
            <p className="font-display text-[16px] font-semibold tracking-tight text-foreground">
              No bundle matches “{query.trim()}”
            </p>
            <p className="mx-auto mt-2 max-w-[42ch] text-[13.5px] leading-6 text-muted-foreground">
              Try the size on its own — 1GB, 5GB — or clear the search to see everything.
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
              className="onyx-btn-ghost mx-auto mt-6"
            >
              Show all bundles
            </button>
          </div>
        )}

        {state === "ready" && total > 0 && (
          <>
            <p className="sr-only" role="status">
              {total} bundle{total === 1 ? "" : "s"} available.
            </p>

            <div className="space-y-10 sm:space-y-12">
              {visibleGroups.map((group) => {
                return (
                  <div key={group.network.id}>
                    <div className="mb-4 flex items-center justify-between gap-4">
                      <h3 className="flex items-center gap-2.5">
                        <span
                          className="mk-cat-mark h-6 w-auto shrink-0 rounded-full px-2.5 text-[10px] tracking-[0.09em]"
                          style={{ "--brand": group.network.color } as CSSProperties}
                        >
                          {group.network.name.toUpperCase()}
                        </span>
                        {group.network.name === "MTN" && mtnLine ? (
                          <span className="yg-speed" data-paused={mtnLine.paused ? "" : undefined} title="Typical time from payment to delivery right now, counting orders still in progress">
                            <i aria-hidden="true" />{mtnLine.text}
                          </span>
                        ) : (<>
                          <span className="font-display text-[15px] font-semibold tracking-tight text-foreground">
                            {group.network.name} bundles
                          </span>
                          <span className="tnum text-[12.5px] text-faint-foreground">
                            {group.rows.length}
                          </span>
                        </>)}
                      </h3>
                    </div>
                    {group.network.name === "MTN" && mtnOff && mtnNotice ? (
                      <MtnPausedPanel onOther={() => setFilter("telecel")} />
                    ) : (<>
                    {group.network.name === "MTN" && (
                      <p className="-mt-2 mb-4"><Link to="/delivery-times" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary-glow underline-offset-2 hover:underline"><CircleHelp size={14} />Why does data sometimes take longer?</Link></p>
                    )}
                    {group.network.name === "MTN" && (
                      <div className="yg-box mb-5 p-4">
                        <div className="mb-2 flex items-center gap-1.5"><p className="text-[13px] font-semibold text-foreground">First time buying for this MTN number? Check it first</p><button type="button" onClick={() => setCheckInfoOpen(true)} aria-label="About the MTN number check" className="text-faint-foreground hover:text-primary-glow"><Info size={15} /></button></div>
                        <MtnCheckField source="shop" />
                        <MtnCheckInfoSheet open={checkInfoOpen} onClose={() => setCheckInfoOpen(false)} />
                      </div>
                    )}

                    <BundleGrid rows={group.rows} onBuy={buy} />
                    </>)}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {state === "ready" && total > 0 && (
          <p className="mt-8 flex items-start gap-2.5 text-[12.5px] leading-5 text-faint-foreground">
            <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary-glow" aria-hidden="true" />
            Where no validity is shown, the network sets it when the bundle lands. Prices can change
            when the networks change theirs.
          </p>
        )}
      </div>
    </section>
  );
}
