"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { reportSummary } from "@/app/registry/reportSummary";
import { selectPublishedSpotlight } from "@/app/registry/registrySpotlight";
import { ArrowUpRight, BadgeCheck, CalendarClock, CheckCircle2, Search, ShieldAlert, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { catalogHref, catalogOutcomes as outcomes, catalogSeverities as severities, catalogSorts, parseCatalogControls, type CatalogControls } from "@/lib/publicCatalogNavigation";
import ExtensionIcon from "@/app/ExtensionIcon";
import { deriveTrustTier } from "@/lib/trustTiers";
import { assessmentPresentation } from "@/lib/publicAssessment";
import type { PublicInventoryItem } from "@/lib/productData";
import { addBasketItem } from "@/lib/multiScan/client";
import { makePendingSelectionDestination, readStoredBasket, updateStoredBasket } from "@/lib/multiScan/pendingSelection";
import styles from "@/app/registry/registry.module.css";

const labels = { allow: "Analyzed", review: "Attention", block: "Flagged by policy", incomplete: "Analysis pending" } as const;
export default function InventoryClient({ items, matches, totalCount, resultDescription, controls }: { items: PublicInventoryItem[]; matches: number; totalCount: number; resultDescription: string; controls: CatalogControls }) {
  const router = useRouter();
  const [values, setValues] = useState(controls);
  const latest = useRef(controls);
  const requested = useRef<CatalogControls | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typing = useRef(false);
  const controlsRef = useRef<HTMLDivElement>(null);
  const { query, outcome, severity, sort } = values;
  const activeFilters = Number(outcome !== "all") + Number(severity !== "all") + Number(Boolean(query.trim()));
  const [account, setAccount] = useState<{ id: string; provider: string } | null>(null);
  const [sessionState, setSessionState] = useState<"loading" | "ready" | "error">("loading");
  const [basketCount, setBasketCount] = useState(0);
  const [basketMessage, setBasketMessage] = useState("");
  const resolving = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    void fetch("/api/auth/session", { cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("Session unavailable");
      return response.json();
    }).then(async body => {
      if (!active) return;
      let user = null;
      if (body?.user?.id) {
        const eligibility = await fetch("/api/multi-scans/usage", { cache: "no-store" });
        if (!eligibility.ok) throw new Error("Multi-scanning unavailable");
        user = { id: String(body.user.id), provider: String(body.user.provider || "") };
      }
      if (!active) return;
      setAccount(user);
      setSessionState("ready");
      if (user) {
        try { setBasketCount(readStoredBasket(localStorage, user.id).length); }
        catch { setBasketCount(0); }
      }
    }).catch(() => { if (active) setSessionState("error"); });
    return () => { active = false; };
  }, []);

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
      const result = await updateStoredBasket(account.id, current => addBasketItem(current, selection));
      if (result.error) { setBasketMessage(result.error); return; }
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
    <div className={styles.resultMeta}><span><SlidersHorizontal/> {matches.toLocaleString()} of {totalCount.toLocaleString()} reports</span>{activeFilters ? <button onClick={clear}>Clear {activeFilters} filter{activeFilters===1?"":"s"}</button>:<span>{resultDescription}</span>}</div>
    {basketMessage ? <p className={styles.basketStatus} role="status">{basketMessage} {basketCount ? <Link href="/workspace/multi-scanning">Open Multi-scanning ({basketCount})</Link> : null}</p> : null}
    <div className="gr:grid gr:gap-4 gr:md:grid-cols-2 gr:xl:grid-cols-3" aria-live="polite">{items.map(item=><RegistryCard item={item} key={item.scan_id} onAdd={()=>void addToBatch(item)} signedIn={Boolean(account)} checkingSession={sessionState === "loading"} />)}</div>
    {!items.length ? <div className={styles.empty}><ShieldAlert/><h3>No reports match this view.</h3><p>Clear the active filters, or search the registry above to find an extension that has not been analyzed yet.</p><button onClick={clear}>Clear filters</button></div>:null}
  </>;
}

function RegistryCard({item,onAdd,signedIn,checkingSession}:{item:PublicInventoryItem;onAdd:()=>void;signedIn:boolean;checkingSession:boolean}) {
  const assessment = assessmentPresentation(item);
  const tier = deriveTrustTier({ decision: item.decision === "incomplete" ? null : item.decision, analysis_status: "complete" });
  const decision = item.decision === "review" ? "Review required"
    : tier.tier === "unanalyzed" ? labels.incomplete : title(tier.label);
  const profileHref = item.registry === "openvsx" ? `/extensions/open-vsx/${encodeURIComponent(item.extension_id)}` : `/extensions/${encodeURIComponent(item.extension_id)}`;
  // Published Marketplace rows can open the exact immutable scan. Open VSX
  // still uses its marketplace-specific profile; do not infer a cross-registry report URL.
  const exactReport = item.registry === "openvsx" ? null : selectPublishedSpotlight([item]);
  return <article className={styles.card}>
    <header><Link href={profileHref} prefetch={false} aria-label={`Open ${item.display_name} extension profile`}><ExtensionIcon iconUrl={item.icon_url} publisher={item.publisher} name={item.display_name}/><div><strong title={item.display_name}>{item.display_name}{item.publisher_verified?<BadgeCheck aria-label="Verified publisher"/>:null}</strong><span>{item.publisher} · {item.extension_id}</span></div></Link><ArrowUpRight aria-hidden="true"/></header>
    <div className={`${styles.outcome} ${styles[assessment.decision]}`}><span>{assessment.decision === "allow" ? <CheckCircle2/> : <ShieldAlert/>}{assessment.label || decision}</span>{!assessment.label && <small>{title(item.severity)} severity</small>}</div>
    <p className={assessment.label ? styles.assessmentNotice : undefined}>{assessment.label ? assessment.reason : reportSummary(item.decision_reason) || item.description}</p>
    <div className={styles.cardFacts}><span><CalendarClock/> Analyzed {shortDate(item.scanned_at)}</span><span><b>{item.coverage_percent}%</b> scan coverage</span></div>
    <footer><span>Version <code>{item.version}</code></span><Link href={exactReport?.href ?? profileHref} prefetch={false}>{exactReport ? "View exact report" : "View extension"} <ArrowUpRight aria-hidden="true"/></Link></footer>
    <button type="button" className={styles.addToBatch} disabled={checkingSession} onClick={onAdd}>{signedIn ? "Add to batch" : "Sign in to add to batch"}</button>
  </article>;
}

function title(value:string){return value.toLowerCase().replace(/^./,letter=>letter.toUpperCase())}
function shortDate(value:string){return new Intl.DateTimeFormat("en",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(new Date(value))}
