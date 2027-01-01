"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { reportSummary } from "@/app/registry/reportSummary";
import { selectPublishedSpotlight } from "@/app/registry/registrySpotlight";
import { ArrowUpRight, BadgeCheck, CalendarClock, CheckCircle2, Search, ShieldAlert, SlidersHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ExtensionIcon from "@/app/ExtensionIcon";
import { deriveTrustTier } from "@/lib/trustTiers";
import type { PublicInventory, PublicInventoryItem } from "@/lib/productData";
import { addBasketItem } from "@/lib/multiScan/client";
import { makePendingSelectionDestination, readStoredBasket, updateStoredBasket } from "@/lib/multiScan/pendingSelection";
import { useMultiScanPrincipal } from "@/lib/multiScan/usePrincipal";
import styles from "@/app/registry/registry.module.css";

const outcomes = ["all", "allow", "review", "block", "incomplete"] as const;
const severities = ["all", "critical", "high", "medium", "low", "info"] as const;
const labels = { allow: "Analyzed", review: "Attention", block: "Flagged by policy", incomplete: "Analysis pending" } as const;
type InventorySort = "recent" | "severity" | "name";
// Rendering every report at once produced a ~37,000px page. Page in batches.
const PAGE_SIZE = 24;

export default function InventoryClient({ inventory, totalCount, resultDescription, initialQuery = "", initialOutcome = "all", initialSeverity = "all", initialSort = "recent" }: { inventory: PublicInventory; totalCount?: number; resultDescription?: string; initialQuery?: string; initialOutcome?: (typeof outcomes)[number]; initialSeverity?: (typeof severities)[number]; initialSort?: InventorySort }) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [outcome, setOutcome] = useState<(typeof outcomes)[number]>(initialOutcome);
  const [severity, setSeverity] = useState<(typeof severities)[number]>(initialSeverity);
  const [sort, setSort] = useState<InventorySort>(initialSort);
  const rows = useMemo(() => inventory.items.filter((item) => {
    const matchesText = `${item.display_name} ${item.extension_id} ${item.publisher}`.toLowerCase().includes(query.trim().toLowerCase());
    return matchesText && (outcome === "all" || item.decision === outcome) && (severity === "all" || item.severity.toLowerCase() === severity);
  }).sort((a,b) => sort === "name" ? a.display_name.localeCompare(b.display_name) : sort === "severity" ? severityRank(b.severity) - severityRank(a.severity) : b.scanned_at.localeCompare(a.scanned_at)), [inventory.items,outcome,query,severity,sort]);
  const activeFilters = Number(outcome !== "all") + Number(severity !== "all") + Number(Boolean(query));
  const [visible, setVisible] = useState(PAGE_SIZE);
  const filterKey = `${query}|${outcome}|${severity}|${sort}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) { setPrevFilterKey(filterKey); setVisible(PAGE_SIZE); }
  const shown = rows.slice(0, visible);
  const session = useMultiScanPrincipal();
  const account = session.status === "ready" ? session.principal : null;
  const accountRef = useRef(account?.id);
  useLayoutEffect(() => { accountRef.current = account?.id; }, [account?.id]);
  const sessionState = session.status === "checking" ? "loading" : session.status === "error" ? "error" : "ready";
  const [basketCount, setBasketCount] = useState(0);
  const [basketMessage, setBasketMessage] = useState("");
  const resolving = useRef(new Set<string>());

  useEffect(() => {
    let live = true;

    const sync = () => {
      if (!account?.id) { setBasketCount(0); return; }
      try { setBasketCount(readStoredBasket(localStorage, account.id).length); }
      catch { setBasketCount(0); }
    };
    queueMicrotask(() => { if (live) { setBasketMessage(""); sync(); } });
    window.addEventListener("multi-scan-basket", sync);
    window.addEventListener("storage", sync);
    return () => { live = false; window.removeEventListener("multi-scan-basket", sync); window.removeEventListener("storage", sync); };
  }, [account?.id]);

  async function addToBatch(item: PublicInventoryItem) {
    if (sessionState !== "ready") { setBasketMessage("Could not check your session. Refresh and try again."); return; }
    if (resolving.current.has(item.scan_id)) return;
    let registry = item.registry;
    if (!registry) {
      resolving.current.add(item.scan_id);
      setBasketMessage("Checking the public release registry…");
      try {
        const params = new URLSearchParams({ id: item.extension_id, version: item.version, scanId: item.scan_id, sha256: item.artifact_sha256 });
        const response = await fetch(`/api/public/selection-registry?${params}`, { cache: "no-store" });
        const body = response.ok ? await response.json() : null;
        if (body?.registry !== "vs-marketplace" && body?.registry !== "openvsx") throw new Error();
        registry = body.registry;
      } catch {
        setBasketMessage("The registry for this exact release could not be confirmed. Try again.");
        return;
      } finally { resolving.current.delete(item.scan_id); }
    }
    const selection = { extension_id: item.extension_id, version: item.version, registry };
    if (!account) {
      try { router.push(`/account?next=${encodeURIComponent(makePendingSelectionDestination(selection))}`); }
      catch { setBasketMessage("This release could not be selected."); }
      return;
    }
    try {
      const check = await fetch("/api/multi-scans/usage", { cache: "no-store" });
      const current = check.ok ? await check.json() : null;
      if (accountRef.current !== account.id) return;
      if (current?.user_id !== account.id) { session.invalidate(); return; }
      const result = await updateStoredBasket(account.id, current => {
        if (accountRef.current !== account.id) throw new Error("Account changed.");
        return addBasketItem(current, selection);
      });
      if (accountRef.current !== account.id) return;
      if (result.error) { setBasketMessage(result.error); return; }
      setBasketCount(result.items.length);
      setBasketMessage(`${item.extension_id} added to the batch basket.`);
      window.dispatchEvent(new Event("multi-scan-basket"));
    } catch { setBasketMessage("Your browser could not save the batch basket."); }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (query.trim()) params.set("filter", query.trim()); else params.delete("filter");
    if (outcome !== "all") params.set("outcome", outcome); else params.delete("outcome");
    if (severity !== "all") params.set("severity", severity); else params.delete("severity");
    if (sort !== "recent") params.set("sort", sort); else params.delete("sort");
    const next = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${next ? `?${next}` : ""}${window.location.hash}`);
  }, [outcome, query, severity, sort]);

  return <>
    <div className={styles.controls}>
      <label className={styles.filterSearch}><Search/><input value={query} onChange={(event)=>setQuery(event.target.value)} placeholder="Filter these public reports" aria-label="Filter public extension reports"/></label>
      <div className={styles.selects}><label><span>Outcome</span><select value={outcome} onChange={(event)=>setOutcome(event.target.value as typeof outcome)}>{outcomes.map(value=><option key={value} value={value}>{value === "all" ? "All outcomes" : labels[value]}</option>)}</select></label><label><span>Severity</span><select value={severity} onChange={(event)=>setSeverity(event.target.value as typeof severity)}>{severities.map(value=><option key={value} value={value}>{value === "all" ? "All severities" : title(value)}</option>)}</select></label><label><span>Sort</span><select value={sort} onChange={(event)=>setSort(event.target.value as typeof sort)}><option value="recent">Recently analyzed</option><option value="severity">Highest severity</option><option value="name">Extension name</option></select></label></div>
    </div>
    <div className={styles.resultMeta}><span><SlidersHorizontal/> {rows.length} of {(totalCount ?? inventory.items.length).toLocaleString()} reports</span>{activeFilters ? <button onClick={()=>{setQuery("");setOutcome("all");setSeverity("all")}}>Clear {activeFilters} filter{activeFilters===1?"":"s"}</button>:<span>{resultDescription || "Latest report per extension"}</span>}</div>
    <p className={styles.basketStatus}>Batch selections use the version and registry. The scan artifact is resolved when you start the batch.</p>
    {basketMessage ? <p className={styles.basketStatus} role="status">{basketMessage} {account && basketCount ? <Link href="/workspace/multi-scanning">Open Multi-scanning ({basketCount})</Link> : null}</p> : null}
    <div className="gr:grid gr:gap-4 gr:md:grid-cols-2 gr:xl:grid-cols-3" aria-live="polite">{shown.map(item=><RegistryCard item={item} key={item.scan_id} onAdd={()=>void addToBatch(item)} signedIn={Boolean(account)} checkingSession={sessionState === "loading"} />)}</div>
    {rows.length > visible ? <div className={styles.showMore}><button onClick={()=>setVisible(count=>count+PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, rows.length-visible)} more of {rows.length} reports</button></div> : null}
    {!rows.length ? <div className={styles.empty}><ShieldAlert/><h3>No reports match this view.</h3><p>Clear the active filters, or search the registry above to find an extension that has not been analyzed yet.</p><button onClick={()=>{setQuery("");setOutcome("all");setSeverity("all")}}>Clear filters</button></div>:null}
  </>;
}

function RegistryCard({item,onAdd,signedIn,checkingSession}:{item:PublicInventoryItem;onAdd:()=>void;signedIn:boolean;checkingSession:boolean}) {
  const tier = deriveTrustTier({ decision: item.decision === "incomplete" ? null : item.decision, analysis_status: "complete" });
  const decision = tier.tier === "unanalyzed" ? labels.incomplete : title(tier.label);
  const profileHref = item.registry === "openvsx" ? `/extensions/open-vsx/${encodeURIComponent(item.extension_id)}` : `/extensions/${encodeURIComponent(item.extension_id)}`;
  // Published Marketplace rows can open the exact immutable scan. Open VSX
  // still uses its marketplace-specific profile; do not infer a cross-registry report URL.
  const exactReport = item.registry === "openvsx" ? null : selectPublishedSpotlight([item]);
  return <article className={styles.card}>
    <header><Link href={profileHref} prefetch={false} aria-label={`Open ${item.display_name} extension profile`}><ExtensionIcon iconUrl={item.icon_url} publisher={item.publisher} name={item.display_name}/><div><strong title={item.display_name}>{item.display_name}{item.publisher_verified?<BadgeCheck aria-label="Verified publisher"/>:null}</strong><span>{item.publisher} · {item.extension_id}</span></div></Link><ArrowUpRight aria-hidden="true"/></header>
    <div className={`${styles.outcome} ${styles[item.decision]}`}><span>{item.decision === "allow" ? <CheckCircle2/> : <ShieldAlert/>}{decision}</span><small>{title(item.severity)} severity</small></div>
    <p>{reportSummary(item.decision_reason) || item.description}</p>
    <div className={styles.cardFacts}><span><CalendarClock/> Analyzed {shortDate(item.scanned_at)}</span><span><b>{item.coverage_percent}%</b> scan coverage</span></div>
    <footer><span>Version <code>{item.version}</code></span><Link href={exactReport?.href ?? profileHref} prefetch={false}>{exactReport ? "View exact report" : "View extension"} <ArrowUpRight aria-hidden="true"/></Link></footer>
    <button type="button" className={styles.addToBatch} disabled={checkingSession} onClick={onAdd}>{signedIn ? "Add to batch" : "Sign in to add to batch"}</button>
  </article>;
}

function title(value:string){return value.toLowerCase().replace(/^./,letter=>letter.toUpperCase())}
function shortDate(value:string){return new Intl.DateTimeFormat("en",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(new Date(value))}
function severityRank(value:string){return ({CRITICAL:5,HIGH:4,MEDIUM:3,LOW:2,INFO:1}[value]||0)}
