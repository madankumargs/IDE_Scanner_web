"use client";

import { useRef as useCatalogRef } from "react";
import { catalogHref, catalogOutcomes as outcomes, catalogSeverities as severities, catalogSorts, parseCatalogControls, type CatalogControls } from "@/lib/publicCatalogNavigation";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { reportSummary } from "@/app/registry/reportSummary";
import { selectPublishedSpotlight } from "@/app/registry/registrySpotlight";
import { ArrowUpRight, BadgeCheck, CalendarClock, CheckCircle2, Search, ShieldAlert, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import ExtensionIcon from "@/app/ExtensionIcon";
import { deriveTrustTier } from "@/lib/trustTiers";
import { assessmentPresentation } from "@/lib/publicAssessment";
import type { PublicInventory, PublicInventoryItem } from "@/lib/productData";
import { addBasketItem, basketStorageKey, type BasketItem } from "@/lib/multiScan/client";
import styles from "@/app/registry/registry.module.css";

const labels = { allow: "Analyzed", review: "Attention", block: "Flagged by policy", incomplete: "Analysis pending" } as const;
type InventorySort = "recent" | "severity" | "name";
// Rendering every report at once produced a ~37,000px page. Page in batches.
const PAGE_SIZE = 24;

type InventoryProps = { inventory: PublicInventory; totalCount?: number; resultDescription?: string; initialQuery?: string; initialOutcome?: (typeof outcomes)[number]; initialSeverity?: (typeof severities)[number]; initialSort?: InventorySort };

export default function InventoryClient({ filterScope = "page", ...props }: InventoryProps & { filterScope?: "page" | "registry" }) {
  const { inventory } = props;
  // Filter by the visible outcome. Preserve immutable evidence for the report link.
  const displayed = useMemo(() => ({ ...inventory, items: inventory.items.map(item =>
    assessmentPresentation(item).decision === "incomplete" ? { ...item, [sourceRow]: item, decision: "incomplete" as const } : item) }), [inventory]);
  if (filterScope === "registry") return <ReportList {...props}/>;
  return <>
    <div className={styles.resultMeta}><span>Filters and sorting apply only to this page.</span></div>
    <ReportList {...props} inventory={displayed} totalCount={props.inventory.items.length}/>
  </>;
}

function ReportList({ inventory, totalCount, resultDescription, initialQuery = "", initialOutcome = "all", initialSeverity = "all", initialSort = "recent" }: InventoryProps) {
  const router = useRouter();
  const rows = inventory.items;
  const [visible, setVisible] = useState(PAGE_SIZE);
  const matches = inventory.totals.releases;
  const controls = useMemo(() => parseCatalogControls({ filter: initialQuery, outcome: initialOutcome, severity: initialSeverity, sort: initialSort }), [initialQuery, initialOutcome, initialSeverity, initialSort]);
  const [values, setValues] = useState(controls);
  const latest = useCatalogRef(controls);
  const requested = useCatalogRef<CatalogControls | null>(null);
  const timer = useCatalogRef<ReturnType<typeof setTimeout> | null>(null);
  const typing = useCatalogRef(false);
  const controlsRef = useCatalogRef<HTMLDivElement>(null);
  const { query, outcome, severity, sort } = values;
  const activeFilters = Number(outcome !== "all") + Number(severity !== "all") + Number(Boolean(query.trim()));
  const shown = rows.slice(0, visible);
  const [account, setAccount] = useState<{ id: string; provider: string } | null>(null);
  const [basketCount, setBasketCount] = useState(0);
  const [basketMessage, setBasketMessage] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/auth/session", { cache: "no-store" }).then(response => response.json()).then(body => {
      if (!active) return;
      const user = body?.user?.id && body.user.provider !== "supabase" ? { id: String(body.user.id), provider: String(body.user.provider || "") } : null;
      setAccount(user);
      if (user) {
        try { setBasketCount(JSON.parse(localStorage.getItem(basketStorageKey(user.id)) || "[]").length); }
        catch { setBasketCount(0); }
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  function addToBatch(item: PublicInventoryItem) {
    if (!account) {
      router.push(`/account?next=${encodeURIComponent("/workspace/multi-scanning")}`);
      return;
    }
    try {
      const key = basketStorageKey(account.id);
      const current = JSON.parse(localStorage.getItem(key) || "[]") as BasketItem[];
      const result = addBasketItem(current, { extension_id: item.extension_id, version: item.version, ...(item.registry ? { registry: item.registry } : {}) });
      if (result.error) { setBasketMessage(result.error); return; }
      localStorage.setItem(key, JSON.stringify(result.items));
      setBasketCount(result.items.length);
      setBasketMessage(`${item.extension_id} added to the batch basket.`);
      window.dispatchEvent(new Event("multi-scan-basket"));
    } catch { setBasketMessage("Your browser could not save the batch basket."); }
  }

  useEffect(() => {
    const target = requested.current;
    if (target && (target.query !== controls.query || target.outcome !== controls.outcome
      || target.severity !== controls.severity || target.sort !== controls.sort)) return;
    requested.current = null;
    if (!typing.current) { latest.current = controls; setValues(controls); }
  }, [controls]);

  useEffect(() => {
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let restoreFrame = 0;
    function restore() {
      if (timer.current) clearTimeout(timer.current);
      typing.current = false;
      requested.current = null;
      const p = new URLSearchParams(window.location.search);
      const next = parseCatalogControls({ filter: p.get("filter") || "", outcome: p.get("outcome") || "", severity: p.get("severity") || "", sort: p.get("sort") || "" });
      latest.current = next;
      setValues(next);
      // Browsers may restore native form values after popstate/pageshow.
      // Reapply the URL state after that restoration, including on BFCache returns.
      if (restoreTimer) clearTimeout(restoreTimer);
      cancelAnimationFrame(restoreFrame);
      restoreTimer = setTimeout(() => {
        restoreFrame = requestAnimationFrame(() => {
          const root = controlsRef.current;
          if (!root || latest.current !== next) return;
          const input = root.querySelector<HTMLInputElement>("input");
          if (input) input.value = next.query;
          for (const key of ["outcome", "severity", "sort"] as const) {
            const select = root.querySelector<HTMLSelectElement>(`select[name="${key}"]`);
            if (select) select.value = next[key];
          }
        });
      }, 0);
    }
    function onLink(event: MouseEvent) {
      if (typing.current && event.target instanceof Element && event.target.closest("a[href]")) restore();
    }
    window.addEventListener("popstate", restore);
    window.addEventListener("pageshow", restore);
    document.addEventListener("click", onLink, true);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("click", onLink, true);
      if (timer.current) clearTimeout(timer.current);
      if (restoreTimer) clearTimeout(restoreTimer);
      cancelAnimationFrame(restoreFrame);
    };
  }, []);

  function navigate(next: CatalogControls, replace = false) {
    if (timer.current) clearTimeout(timer.current);
    typing.current = false;
    requested.current = { ...next, query: next.query.trim().slice(0, 200) };
    const href = catalogHref(new URLSearchParams(window.location.search), next) + window.location.hash;
    if (replace) router.replace(href, { scroll: false });
    // Explicit filters start a document navigation so Back after a reload
    // restores the matching server-rendered rows as well as the URL.
    else window.location.assign(href);
  }
  function change(next: CatalogControls, debounce = false) {
    latest.current = next;
    setValues(next);
    if (timer.current) clearTimeout(timer.current);
    if (debounce) {
      typing.current = true;
      timer.current = setTimeout(() => navigate(latest.current, true), 300);
    } else navigate(next);
  }
  function clear() { change({ ...latest.current, query: "", outcome: "all", severity: "all" }); }

  return <>
    <div className={styles.controls} ref={controlsRef}>
      <label className={styles.filterSearch}><Search/><input autoComplete="off" value={query} maxLength={200} onChange={event => change({ ...latest.current, query: event.target.value }, true)} placeholder="Filter these public reports" aria-label="Filter public extension reports"/></label>
      <div className={styles.selects}>
        <label><span>Outcome</span><select name="outcome" autoComplete="off" value={outcome} onChange={event => change({ ...latest.current, outcome: event.target.value as typeof outcome })}>{outcomes.map(value=><option key={value} value={value}>{value === "all" ? "All outcomes" : labels[value]}</option>)}</select></label>
        <label><span>Severity</span><select name="severity" autoComplete="off" value={severity} onChange={event => change({ ...latest.current, severity: event.target.value as typeof severity })}>{severities.map(value=><option key={value} value={value}>{value === "all" ? "All severities" : title(value)}</option>)}</select></label>
        <label><span>Sort</span><select name="sort" autoComplete="off" value={sort} onChange={event => change({ ...latest.current, sort: event.target.value as typeof sort })}>{catalogSorts.map(value => <option key={value} value={value}>{value === "recent" ? "Recently analyzed" : value === "severity" ? "Highest severity" : "Extension name"}</option>)}</select></label>
      </div>
    </div>
    <div className={styles.resultMeta}><span><SlidersHorizontal/> {matches.toLocaleString()} of {(totalCount ?? inventory.items.length).toLocaleString()} reports</span>{activeFilters ? <button onClick={clear}>Clear {activeFilters} filter{activeFilters===1?"":"s"}</button>:<span>{resultDescription}</span>}</div>
    {basketMessage ? <p className={styles.basketStatus} role="status">{basketMessage} {basketCount ? <Link href="/workspace/multi-scanning">Open Multi-scanning ({basketCount})</Link> : null}</p> : null}
    <div className="gr:grid gr:gap-4 gr:md:grid-cols-2 gr:xl:grid-cols-3" aria-live="polite">{shown.map(item=><RegistryCard item={item} key={item.scan_id} onAdd={()=>addToBatch(item)} signedIn={Boolean(account)} />)}</div>
    {rows.length > visible ? <div className={styles.showMore}><button onClick={()=>setVisible(count=>count+PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, rows.length-visible)} more of {rows.length} reports</button></div> : null}
    {!shown.length ? <div className={styles.empty}><ShieldAlert/><h3>No reports match this view.</h3><p>Clear the active filters, or search the registry above to find an extension that has not been analyzed yet.</p><button onClick={clear}>Clear filters</button></div>:null}
  </>;
}

function RegistryCard({item,onAdd,signedIn}:{item:PublicInventoryItem;onAdd:()=>void;signedIn:boolean}) {
  const tier = deriveTrustTier({ decision: item.decision === "incomplete" ? null : item.decision, analysis_status: "complete" });
  const decision = item.decision === "review" ? "Review required"
    : tier.tier === "unanalyzed" ? labels.incomplete : title(tier.label);
  const assessment = assessmentPresentation(item);
  const profileHref = item.registry === "openvsx" ? `/extensions/open-vsx/${encodeURIComponent(item.extension_id)}` : `/extensions/${encodeURIComponent(item.extension_id)}`;
  // Published Marketplace rows can open the exact immutable scan. Open VSX
  // still uses its marketplace-specific profile; do not infer a cross-registry report URL.
  const exactReport = item.registry === "openvsx" ? null : selectPublishedSpotlight([reportEvidence(item)]);
  return <article className={styles.card}>
    <header><Link href={profileHref} prefetch={false} aria-label={`Open ${item.display_name} extension profile`}><ExtensionIcon iconUrl={item.icon_url} publisher={item.publisher} name={item.display_name}/><div><strong title={item.display_name}>{item.display_name}{item.publisher_verified?<BadgeCheck aria-label="Verified publisher"/>:null}</strong><span>{item.publisher} · {item.extension_id}</span></div></Link><ArrowUpRight aria-hidden="true"/></header>
    <div className={`${styles.outcome} ${styles[assessment.decision]}`}><span>{assessment.decision === "allow" ? <CheckCircle2/> : <ShieldAlert/>}{assessment.label || decision}</span>{!assessment.label && <small>{title(item.severity)} severity</small>}</div>
    <p className={assessment.label ? styles.assessmentNotice : undefined}>{assessment.label ? assessment.reason : reportSummary(item.decision_reason) || item.description}</p>
    <div className={styles.cardFacts}><span><CalendarClock/> Analyzed {shortDate(item.scanned_at)}</span><span><b>{item.coverage_percent}%</b> scan coverage</span></div>
    <footer><span>Version <code>{item.version}</code></span><Link href={exactReport?.href ?? profileHref} prefetch={false}>{exactReport ? "View exact report" : "View extension"} <ArrowUpRight aria-hidden="true"/></Link></footer>
    <button type="button" className={styles.addToBatch} onClick={onAdd}>{signedIn ? "Add to batch" : "Sign in to add to batch"}</button>
  </article>;
}

const sourceRow = Symbol("sourceRow");
function reportEvidence(row: PublicInventoryItem & { [sourceRow]?: PublicInventoryItem }) {
  return row[sourceRow] ?? row;
}

function title(value:string){return value.toLowerCase().replace(/^./,letter=>letter.toUpperCase())}
function shortDate(value:string){return new Intl.DateTimeFormat("en",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(new Date(value))}
