import Link from "next/link";
import { reportSummary } from "@/app/registry/reportSummary";
import { ArrowRight, ShieldCheck } from "lucide-react";
import ExtensionSearch from "@/app/ExtensionSearch";
import InventoryClient from "@/app/InventoryClient";
import { loadPublicCatalog } from "@/lib/publicCatalogLoader";
import { filterSortPage } from "@/lib/publicCatalogQuery";
import { catalogHref, catalogQuery, parseCatalogControls } from "@/lib/publicCatalogNavigation";
import type { PublicInventory } from "@/lib/productData";
import { getPublicMetrics } from "@/lib/publicMetrics";
import { getDiscoverablePublicReleases } from "@/lib/publicReleaseDiscovery";
import { publishedAnalysisAge, selectPublishedSpotlight } from "@/app/registry/registrySpotlight";
import styles from "@/app/registry/registry.module.css";

const popular = ["GitHub Copilot", "Cline", "Continue", "ESLint", "Docker"];

const emptyInventory: PublicInventory = { availability: "unavailable", items: [], totals: { extensions: 0, releases: 0, complete: 0, allowed: 0, expected: 0, investigate: 0, review: 0, blocked: 0, lastScannedAt: null } };

export default async function ExtensionRegistryPage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; page?: string; retry?: string; filter?: string; outcome?: string; severity?: string; sort?: string }> }) {
  const { q: rawQuery, view, page: rawPage, filter, outcome: rawOutcome, severity: rawSeverity, sort: rawSort } = await searchParams;
  const q = typeof rawQuery === "string" ? rawQuery.slice(0, 200) : "";
  const historyView = view === "history";
  const controls = parseCatalogControls({ filter, outcome: rawOutcome, severity: rawSeverity, sort: rawSort });
  const catalog = await loadPublicCatalog();
  const inventory = catalog?.inventory || emptyInventory;
  const unavailable = !catalog;
  const result = filterSortPage(historyView ? catalog?.history || [] : inventory.items, catalogQuery(controls, rawPage));
  const page = result.page;
  const base = new URLSearchParams();
  if (q) base.set("q", q);
  if (historyView) base.set("view", "history");
  const pageHref = (nextPage: number) => catalogHref(base, controls, nextPage);
  const retryParams = new URLSearchParams(pageHref(page).split("?")[1] || "");
  retryParams.set("retry", "1");
  const [metrics, discoverableReleases] = await Promise.all([
    getPublicMetrics(),
    !unavailable && !historyView && page === 1 && !q && !controls.query && controls.outcome === "all"
      && controls.severity === "all" && controls.sort === "recent"
      ? getDiscoverablePublicReleases().catch(() => [])
      : [],
  ]);
  const reviewCount = inventory.totals.review + inventory.totals.blocked;
  // Keep historical reports linkable on their cards without featuring them as current.
  const spotlight = selectPublishedSpotlight(inventory.items.filter(item =>
    item.assessment_current !== false && item.report_notice_availability !== "unavailable"));
  const freshness = publishedAnalysisAge(inventory.totals.lastScannedAt);
  return <main className={styles.page} data-registry data-ui-controls>
    <section className={styles.registryHeader}>
      <div className={styles.heroCopy}>
        <span className={styles.eyebrow}>Extension registry</span>
        <h1>Find an extension security report.</h1>
      </div>
      <div className={styles.searchPanel}>
        <div className={styles.discoverySearch}>
          <ExtensionSearch themed placeholder="Extension name or ID" initialQuery={q || ""} submitLabel="Find extension" />
        </div>
        <div className={styles.popular}>
          <span>Popular</span>
          {popular.map(name => <Link key={name} href={`/registry?q=${encodeURIComponent(name)}`}>{name}</Link>)}
        </div>
        <div className={styles.searchNote}><p className="gr:text-subtle gr:text-sm">Check the publisher when names are similar.</p><Link href="/registry/removed">VS Marketplace removal history <ArrowRight size={14}/></Link><Link href="/compare/extensions">Compare extensions <ArrowRight size={14}/></Link><Link href="/extensions/check">Check an extension list <ArrowRight size={14}/></Link></div>
      </div>
    </section>

    {unavailable ? <section className={styles.unavailable} role="status"><h2>Registry temporarily unavailable</h2><p>We could not load public reports. This does not mean there are no reports or that an extension is safe.</p>{inventory.lastSuccessfulRefresh ? <p>Last known completed analysis: <time dateTime={inventory.lastSuccessfulRefresh}>{new Date(inventory.lastSuccessfulRefresh).toUTCString()}</time></p> : null}<a href={`/registry?${retryParams}`}>Retry loading reports <ArrowRight /></a><Link href="/status">View service status</Link></section> : <section className={[styles.snapshot,"gr:grid gr:grid-cols-2 gr:md:grid-cols-[1fr_1fr_1fr_1.3fr] gr:gap-x-4"].join(" ")} aria-label="Registry snapshot">
      <div><span>Extensions</span><strong>{inventory.totals.extensions.toLocaleString()}</strong><small>current public reports</small></div>
      <div><span>Versions checked</span><strong>{(metrics.exact_releases_analyzed ?? inventory.totals.releases).toLocaleString()}</strong><small>published reports</small></div>
      <div><span>Needs attention</span><strong>{inventory.assessmentAvailability === "unavailable" ? "Unavailable" : reviewCount.toLocaleString()}</strong><small>{inventory.assessmentAvailability === "unavailable" ? "Notice status could not be verified" : "review or block"}</small></div>
      <div><span>Last published analysis</span><strong className={freshness.recent ? styles.freshValue : styles.staleValue}>{freshness.label}</strong><small>Age of the newest report shown here. <Link href="/status">Check service status</Link></small></div>
    </section>

    }

    <section className={styles.catalog}>
      <h2>{historyView ? "Release history" : "Recent checks"}</h2>
      <nav className={styles.viewTabs} aria-label="Registry report view">
        <Link className={!historyView ? styles.viewTabActive : ""} href={catalogHref(new URLSearchParams(q ? { q } : {}), controls)}>Current public reports {!unavailable ? <strong>{inventory.totals.releases.toLocaleString()}</strong> : null}</Link>
        <Link className={historyView ? styles.viewTabActive : ""} href={catalogHref(new URLSearchParams({ ...(q ? { q } : {}), view: "history" }), controls)}>Published report history <strong>{catalog ? catalog.history.length.toLocaleString() : "Browse"}</strong></Link>
      </nav>
      {!unavailable ? <>
        <InventoryClient items={result.items} matches={result.matches} totalCount={result.total} resultDescription={historyView ? "Results by version" : "Current public reports"} controls={controls}/>
        {result.pages > 1 ? <nav className={styles.pageNav} aria-label={historyView ? "Published report pages" : "Current public report pages"}>
          <span>Page {page} of {result.pages}</span>
          {page > 1 ? <Link href={pageHref(page - 1)} prefetch={false}>Previous</Link> : null}
          {page < result.pages ? <Link href={pageHref(page + 1)} prefetch={false}>Next</Link> : null}
        </nav> : null}
      </> : null}
      {discoverableReleases.length > 0 ? (
        <nav className={styles.popular} aria-label="Published release reviews">
          <span>Published release reviews</span>
          {discoverableReleases.map(({ name, version, path }) => (
            <Link key={path} href={path} prefetch={false}>{name} {version}</Link>
          ))}
        </nav>
      ) : null}
    </section>

    {spotlight && !unavailable && !historyView && !q && !controls.query && controls.outcome === "all" && controls.severity === "all" && controls.sort === "recent" && page === 1 ? <section className={[styles.signalRoom, "gr:grid gr:md:grid-cols-[2fr_3fr] gr:gap-8 gr:lg:gap-16 gr:items-center"].join(" ")}>
      <div className={styles.signalIntro}>
        <span className={styles.eyebrow}><i/> Featured report</span>
        <h2>{spotlight.needsReview ? "Why this update needs review" : "Inside a report"}</h2>
        <p>Check what the extension can access before you install this version.</p>
        <Link href={spotlight.href}>Open the full report <ArrowRight/></Link>
      </div>
      <article className={styles.signalCard}>
        <header>
          <div><span>Published analysis</span><strong>{spotlight.item.display_name}</strong><code>{spotlight.item.extension_id}@{spotlight.item.version}</code></div>
          <em className={styles[`signal${spotlight.tone}`]}>{spotlight.label}</em>
        </header>
        <div className={styles.signalEvidence}>
          <div><small>{spotlight.needsReview ? "Why it needs review" : "Analysis summary"}</small><strong>{reportSummary(spotlight.item.decision_reason) || "Open the report to see what was checked."}</strong></div>
          <div><span><b>{spotlight.item.coverage_percent}%</b> scan coverage</span><span><b>{spotlight.item.severity}</b> highest severity</span></div>
        </div>
        <footer><ShieldCheck/><span>Version {spotlight.item.version}</span><Link href={spotlight.href}>Open report <ArrowRight/></Link></footer>
      </article>
    </section> : null}

    <aside className={styles.trustStrip}>
      <span>Each report covers one version. Check again after an update.</span>
      <Link href="/research">View case studies <ArrowRight/></Link>
    </aside>
  </main>;
}
