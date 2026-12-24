"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import styles from "./compare.module.css";
import {
  AlertTriangle,
  ArrowRight,
  GitCompareArrows,
  LoaderCircle,
  Search,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { trackProductEvent } from "@/lib/analyticsEvents";
import { exactReleaseReportHref, monitorWorkspaceHref, readExactReleaseIntent } from "@/lib/releaseReviewIntent";
import { isConcreteVersion } from "@/lib/marketplaceVersion";
import { chooseEvidenceBaseline, reportedEvidence, type ReportedEvidence } from "./versionSelection";

type Version = {
  version?: string;
  is_latest?: boolean;
  scan_state?: string;
  decision?: string | null;
  latest_scan_id?: string | null;
  coverage_percent?: number | null;
};

type Product = {
  extension?: {
    id?: string;
    display_name?: string;
    publisher?: string;
    description?: string;
    registry?: string;
    publisher_verified?: boolean;
  };
  versions?: Version[];
};

type CompareResult = {
  comparable?: boolean;
  reason?: string;
  from?: Record<string, unknown>;
  to?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  changes?: Record<string, unknown>;
};

type CompletedComparison = {
  extensionId: string;
  name: string;
  baseline: string;
  current: string;
  evidence: CompareResult;
};

export default function ComparePage() {
  return (
    <main className={`gr:bg-canvas gr:text-ink gr:font-sans gr:px-[5.5%] ${styles.page}`}>
      <div className="gr:max-w-5xl gr:mx-auto">
        <header className={styles.header}>
          <span className="gr:inline-flex gr:items-center gr:gap-2 gr:text-accent gr:font-mono gr:text-xs gr:uppercase gr:tracking-wider">
            <GitCompareArrows size={16}/> Release comparison
          </span>
          <h1>What changed in this extension update?</h1>
        </header>
        <Suspense fallback={<CompareLoadingState />}>
          <CompareWorkspace />
        </Suspense>
      </div>
    </main>
  );
}

function CompareLoadingState() {
  return (
    <section className="gr:flex gr:gap-3 gr:items-center gr:py-8" aria-busy="true">
      <LoaderCircle className="spin" aria-label="Loading release comparison" />
      <strong>Loading versions…</strong>
    </section>
  );
}

function CompareWorkspace() {
  const searchParams = useSearchParams();
  const queryExtension = searchParams.get("extension") || "";
  const queryFrom = searchParams.get("from") || "";
  const queryTo = searchParams.get("to") || "";
  const queryFromScanId = searchParams.get("fromScanId") || "";
  const queryToScanId = searchParams.get("toScanId") || "";
  const [extensionId, setExtensionId] = useState(queryExtension);
  const [product, setProduct] = useState<Product | null>(null);
  const [baseline, setBaseline] = useState(queryFrom);
  const [current, setCurrent] = useState(queryTo);
  const [result, setResult] = useState<CompletedComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState("");
  const requestSequence = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  // Invalidate immediately on edits, not after the next request completes.
  // A completed comparison also retains its own immutable display identity.
  const invalidateResult = useCallback(() => {
    requestSequence.current += 1;
    activeRequest.current?.abort();
    activeRequest.current = null;
    setResult(null);
    setLoading(false);
    setComparing(false);
    setError("");
  }, []);

  const loadProduct = useCallback(async (id: string, preferredFrom = "", preferredTo = "") => {
    invalidateResult();
    const sequence = requestSequence.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setProduct(null);
    setBaseline("");
    setCurrent("");
    try {
      const nextProduct = await fetchProduct(id, controller.signal);
      if (sequence !== requestSequence.current || controller.signal.aborted) return;
      const nextVersions = nextProduct.versions || [];
      const nextCurrent = chooseVersion(nextVersions, preferredTo, 0);
      setExtensionId(id);
      setProduct(nextProduct);
      setCurrent(nextCurrent);
      const nextBaseline = chooseEvidenceBaseline(nextVersions, preferredFrom, nextCurrent);
      setBaseline(nextBaseline);
      if (preferredTo && !nextCurrent) {
        setError(`The requested release (${preferredTo}) is unavailable in the returned version list. Choose a release to continue.`);
      } else if (preferredFrom && !nextBaseline) {
        setError(`The requested baseline (${preferredFrom}) is unavailable for this comparison. Choose a baseline to continue.`);
      }
    } catch (cause) {
      if (sequence !== requestSequence.current || controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "The extension could not be loaded.");
    } finally {
      if (sequence === requestSequence.current && !controller.signal.aborted) setLoading(false);
    }
  }, [invalidateResult]);

  useEffect(() => {
    if (!queryExtension) return;
    const timer = window.setTimeout(() => void loadProduct(queryExtension, queryFrom, queryTo), 0);
    return () => {
      window.clearTimeout(timer);
      requestSequence.current += 1;
      activeRequest.current?.abort();
    };
  }, [queryExtension, queryFrom, queryTo, queryFromScanId, queryToScanId, loadProduct]);

  async function loadExtension(event: React.FormEvent) {
    event.preventDefault();
    const id = extensionId.trim();
    if (!id) {
      setError("Enter a publisher.extension ID to load its releases.");
      return;
    }
    await loadProduct(id);
  }

  async function compareReleases(event: React.FormEvent) {
    event.preventDefault();
    if (!extensionId || !baseline || !current || baseline === current) {
      setError("Choose two different releases before comparing.");
      return;
    }
    invalidateResult();
    const sequence = requestSequence.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    const identity = { extensionId, name: product?.extension?.display_name || extensionId, baseline, current };
    setComparing(true);
    try {
      const query = new URLSearchParams({ from: baseline, to: current });
      if (extensionId.trim().toLowerCase() === queryExtension.trim().toLowerCase()) {
        if (queryFromScanId && baseline === queryFrom) query.set("fromScanId", queryFromScanId);
        if (queryToScanId && current === queryTo) query.set("toScanId", queryToScanId);
      }
      const response = await fetch(
        `/api/extensions/${encodeURIComponent(extensionId)}/compare?${query}`,
        { signal: controller.signal },
      );
      const body = (await response.json()) as CompareResult & { error?: string };
      if (sequence !== requestSequence.current || controller.signal.aborted) return;
      if (!response.ok) throw new Error(String(body.error || "The release comparison could not be generated."));
      setResult({ ...identity, evidence: body });
      if (body.comparable === true) trackProductEvent({ name: "release_comparison_completed", source_route: "/compare" });
    } catch (cause) {
      if (sequence !== requestSequence.current || controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "The release comparison could not be generated.");
    } finally {
      if (sequence === requestSequence.current && !controller.signal.aborted) setComparing(false);
    }
  }

  const versions = product?.versions || [];
  const name = product?.extension?.display_name || extensionId || "your extension";
  const matchesRequestedExtension = extensionId.trim().toLowerCase() === queryExtension.trim().toLowerCase();
  const fromPin = (version: string) => matchesRequestedExtension && version === queryFrom ? queryFromScanId : "";
  const toPin = (version: string) => matchesRequestedExtension && version === queryTo ? queryToScanId : "";

  return (
    <>
      <section data-ui-controls className={styles.workspace} aria-label="Choose extension versions" aria-busy={loading || comparing}>
        <form className={styles.lookup} onSubmit={loadExtension}>
          <label>
            <span>Publisher.extension ID</span>
            <div><Search /><input name="extension" autoComplete="off" spellCheck={false} value={extensionId} onChange={(event) => { invalidateResult(); setExtensionId(event.target.value); setProduct(null); setBaseline(""); setCurrent(""); }} placeholder="e.g. ms-python.python" /></div>
          </label>
          <button disabled={loading}>{loading ? <><LoaderCircle className="spin" aria-hidden="true" /> Loading releases…</> : "Load releases"}</button>
        </form>

        {product ? (
          <form className={styles.selectors} onSubmit={compareReleases}>
            <div className={styles.identity} role="group" aria-label="Selected extension">
              <strong>{name}</strong>
              <small>{product.extension?.publisher || "Publisher not reported"} · {product.extension?.registry === "openvsx" ? "Open VSX" : "VS Marketplace"}</small>
            </div>
            <label>
              <span>Comparison baseline</span>
              <select value={baseline} onChange={(event) => { invalidateResult(); setBaseline(event.target.value); }}>
                <option value="">Choose a release</option>
                {versions.filter(item => item.version).map((item) => <option key={`from-${item.version}`} value={item.version}>{item.version}{item.is_latest ? " · latest" : ""} · {reportedEvidence(item, fromPin(item.version || "")).label}</option>)}
              </select>
            </label>
            <ArrowRight className={styles.arrow} aria-hidden="true" />
            <label>
              <span>Release to inspect</span>
              <select value={current} onChange={(event) => { invalidateResult(); setCurrent(event.target.value); }}>
                <option value="">Choose a release</option>
                {versions.filter(item => item.version).map((item) => <option key={`to-${item.version}`} value={item.version}>{item.version}{item.is_latest ? " · latest" : ""} · {reportedEvidence(item, toPin(item.version || "")).label}</option>)}
              </select>
            </label>
            <button disabled={comparing || !baseline || !current || baseline === current}>{comparing ? <><LoaderCircle className="spin" aria-hidden="true" /> Checking evidence…</> : "Compare releases"}</button>
          </form>
        ) : loading ? (
          <div className={styles.hint} role="status"><span>Looking up the extension and its available release scans.</span></div>
        ) : (
          <section className={styles.requirements} aria-labelledby="compare-requirements">
            <div>
              <h2 id="compare-requirements">No comparison loaded</h2>
              <p className="gr:text-subtle gr:text-sm">A release delta needs evidence from two different versions of the same extension. Load the extension above to see which releases have scans listed.</p>
              <Link href="/registry" prefetch={false}>Find an extension ID <ArrowRight size={15} aria-hidden="true"/></Link>
            </div>
            <ol className={styles.requirementSteps} role="list" aria-label="Comparison requirements">
              <li><span>01 / Baseline</span><strong>Choose a release to compare against</strong><small>Completed scan required</small></li>
              <li><span>02 / Decision release</span><strong>Choose the version to inspect</strong><small>Completed scan required</small></li>
            </ol>
          </section>
        )}
        {product && !result ? <ComparisonEvidencePanel
          extensionId={extensionId}
          registry={product.extension?.registry}
          versions={versions}
          baseline={baseline}
          current={current}
          fromScanId={fromPin(baseline)}
          toScanId={toPin(current)}
        /> : null}
      </section>

      {error ? <p className="gr:flex gr:gap-3 gr:mt-6 gr:text-review gr:items-center" role="alert"><AlertTriangle /> {error}</p> : null}
      {result ? <ComparisonResult extensionId={result.extensionId} name={result.name} baseline={result.baseline} current={result.current} result={result.evidence} /> : null}
    </>
  );
}

function ComparisonEvidencePanel({ extensionId, registry, versions, baseline, current, fromScanId, toScanId }: {
  extensionId: string;
  registry?: string;
  versions: Version[];
  baseline: string;
  current: string;
  fromScanId: string;
  toScanId: string;
}) {
  const left = reportedEvidence(versions.find(item => item.version === baseline), fromScanId);
  const right = reportedEvidence(versions.find(item => item.version === current), toScanId);
  const finishedAlternative = versions.some(item => item.version && item.version !== current && reportedEvidence(item).kind === "complete");
  const heading = !versions.length ? "No releases listed"
    : !current ? "Choose the release to inspect"
      : !baseline ? (finishedAlternative ? "Choose an analyzed baseline" : "No analyzed baseline listed")
        : baseline === current ? "Choose two different releases"
          : left.kind === "pinned" || right.kind === "pinned" ? "Verify the requested scans"
            : left.kind === "complete" && right.kind === "complete" ? "Two completed scans listed"
              : left.kind === "unavailable" || right.kind === "unavailable" ? "Comparison evidence is not complete"
                : "Evidence availability is unverified";

  const detail = !versions.length
    ? "The returned catalog did not list any releases. Open the registry to look up another extension."
    : !baseline && current && !finishedAlternative
      ? "The catalog does not list another version with a completed scan. A missing listing is not proof that a scan does not exist. Choose a version to check, or inspect the selected release."
      : "These are catalog scan states, not a verified comparison or an approval. Exact scan availability is confirmed when you select Compare releases.";

  return <section className={styles.preflight} aria-labelledby="comparison-preflight">
    <div aria-live="polite">
      <h2 id="comparison-preflight">{heading}</h2>
      <p className="gr:text-subtle gr:text-sm">{detail}</p>
    </div>
    <div className={styles.evidenceGrid}>
      <EvidenceCard label="Baseline" version={baseline} evidence={left} extensionId={extensionId} registry={registry}/>
      <EvidenceCard label="Decision release" version={current} evidence={right} extensionId={extensionId} registry={registry}/>
    </div>
    {!versions.length ? <Link href="/registry" prefetch={false}>Browse the registry <ArrowRight size={14} aria-hidden="true"/></Link> : null}
  </section>;
}

function EvidenceCard({ label, version, evidence, extensionId, registry }: { label: string; version: string; evidence: ReportedEvidence; extensionId: string; registry?: string }) {
  let href: string | null = null;
  let linkLabel = "";
  if (version && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(extensionId)) {
    if (registry === "openvsx" || !isConcreteVersion(version)) {
      href = registry === "openvsx" ? `/extensions/open-vsx/${encodeURIComponent(extensionId)}` : `/extensions/${encodeURIComponent(extensionId)}`;
      linkLabel = "Open extension profile";
    } else if (evidence.scanId) {
      href = exactReleaseReportHref({ extensionId, version, scanId: evidence.scanId });
      linkLabel = evidence.kind === "pinned" ? "Open requested report" : "Open listed report";
    } else if (evidence.kind !== "pinned") {
      href = `/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`;
      linkLabel = "Open version summary";
    }
  }
  return <article className={styles.evidenceCard} aria-label={label}>
    <span>{label}</span>
    <strong>{version || "Not selected"}</strong>
    <small className={evidence.kind === "unavailable" ? styles.missing : undefined}>{version ? evidence.label : "Choose a release"}</small>
    {href ? <Link href={href} prefetch={false} aria-label={`${linkLabel} for ${label.toLowerCase()} ${version}`}>{linkLabel} <ArrowRight size={14} aria-hidden="true"/></Link> : null}
  </article>;
}

function ComparisonResult({ extensionId, name, baseline, current, result }: { extensionId: string; name: string; baseline: string; current: string; result: CompareResult }) {
  const from = result.from || {};
  const to = result.to || {};
  const changes = result.changes || {};
  const outcome = object(changes.outcome);
  const capabilities = object(changes.capabilities);
  const findings = object(changes.findings);
  const dependencies = object(changes.dependencies);
  const files = object(changes.files);
  const comparable = result.comparable === true;
  const release = comparable ? readExactReleaseIntent(new URLSearchParams({
    extension: extensionId,
    version: current,
    scanId: typeof to.scan_id === "string" ? to.scan_id : "",
  }).toString()) : null;
  return <section className="comparisonResult productComparisonResult gr:bg-white gr:text-slate-900 gr:rounded-xl gr:p-5 gr:md:p-8" aria-labelledby="comparison-result-title">
    <div className="comparisonResultHeader">
      <div><span className="compareStep">Comparison result</span><h2 id="comparison-result-title">{name}<span> / release delta</span></h2><p>Comparing {baseline} with {current}. This comparison does not record an approval.</p></div>
      <div className="comparisonNext">
        <Link className="textAction" href={`/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(current)}`}>Open {current} summary <ArrowRight /></Link>
        {release ? <Link className="button buttonQuiet" href={monitorWorkspaceHref(release)}>Monitor this version</Link> : null}
      </div>
    </div>
    {!comparable ? <div className="comparisonUnavailable productComparisonUnavailable"><AlertTriangle /><div><strong>Not comparable yet</strong><p>{String(result.reason || "Both versions need a completed scan before you can compare them.")}</p></div></div> : null}
    <div className="releasePair">
      <ReleaseCard label="Baseline" version={baseline} data={from} extensionId={extensionId} />
      <div className="releasePairArrow" aria-hidden="true"><ArrowRight /></div>
      <ReleaseCard label="Decision release" version={current} data={to} extensionId={extensionId} current />
    </div>
    {comparable ? <>
      {!result.attribution?.evidence_changes ? <p className="comparisonFootnote">Scanner provenance is missing or differs. Finding and capability differences are review context; they cannot be attributed to this update.</p> : null}
      <div className="deltaStrip">
        <Delta label="Decision" value={deltaValue(outcome.decision)} tone={Boolean(object(outcome.decision).changed) ? "attention" : "quiet"} />
        <Delta label="Severity" value={deltaValue(outcome.severity)} tone={Boolean(object(outcome.severity).changed) ? "attention" : "quiet"} />
        <Delta label="Coverage" value={deltaValue(outcome.coverage)} tone="quiet" />
        <Delta label="Evidence basis" value={result.attribution?.evidence_changes ? "Same scanner baseline" : result.attribution?.provenance_known === false ? "Scanner provenance unavailable" : "Mixed scanner baseline"} tone={result.attribution?.evidence_changes ? "good" : "attention"} />
      </div>
      <div className="deltaColumns">
        <DeltaGroup title="Observed access categories" added={array(capabilities.added)} removed={array(capabilities.removed)} empty="Both scans report the same normalized access categories." />
        <DeltaGroup title="Findings" added={array(findings.added)} removed={array(findings.removed)} total={changeCount(findings)} empty="No finding delta was recorded." />
        <DeltaGroup title="Package movement" added={[...array(dependencies.added), ...array(files.added)]} removed={[...array(dependencies.removed), ...array(files.removed)]} changed={array(files.changed)} total={changeCount(dependencies) + changeCount(files)} empty="No dependency or file delta was recorded." />
      </div>
      <p className="comparisonFootnote">{String(result.attribution?.note || "Changes shown are limited to the two packages analyzed.")}</p>
    </> : null}
  </section>;
}

function ReleaseCard({ label, version, data, extensionId, current = false }: { label: string; version: string; data: Record<string, unknown>; extensionId: string; current?: boolean }) {
  const scanId = typeof data.scan_id === "string" ? data.scan_id : "";
  const href = scanId ? `/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}/scans/${encodeURIComponent(scanId)}` : `/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`;
  const decision = String(data.decision || "scan evidence unavailable").replaceAll("_", " ");
  return <article className={`releaseCard ${current ? "isCurrent" : ""}`}><span>{label}</span><strong>{version}</strong><small>{decision.toUpperCase()}</small><dl><div><dt>Coverage</dt><dd>{data.coverage_percent == null ? "—" : `${String(data.coverage_percent)}%`}</dd></div><div><dt>Findings</dt><dd>{data.findings == null ? "—" : String(data.findings)}</dd></div><div><dt>Files</dt><dd>{data.files == null ? "—" : String(data.files)}</dd></div></dl><Link href={href}>{scanId ? "Open scan report" : "Open version summary"} <ArrowRight /></Link></article>;
}

function Delta({ label, value, tone }: { label: string; value: string; tone: "quiet" | "attention" | "good" }) { return <article className={`delta ${tone}`}><span>{label}</span><strong>{value}</strong></article>; }

function DeltaGroup({ title, added, removed, changed = [], total, empty }: { title: string; added: unknown[]; removed: unknown[]; changed?: unknown[]; total?: number; empty: string }) {
  const [expanded, setExpanded] = useState(false);
  const entries = [...added.map((item) => ({ item, kind: "added", symbol: "+" })), ...removed.map((item) => ({ item, kind: "removed", symbol: "−" })), ...changed.map((item) => ({ item, kind: "changed", symbol: "~" }))];
  const count = total ?? entries.length;
  const visible = expanded ? entries : entries.slice(0, 8);
  return <article className="deltaGroup"><header><strong>{title}</strong><span>{count} changes</span></header>{entries.length ? <><div className="deltaItems">{visible.map(({ item, kind, symbol }, index) => <span className={kind} key={`${kind}-${index}`}><b aria-label={kind}>{symbol}</b>{itemLabel(item)}</span>)}</div>{entries.length > 8 ? <button type="button" className="textAction" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? "Show fewer changes" : `Show all ${entries.length} available changes`}</button> : null}{count > entries.length ? <p>{entries.length} of {count} changes included. Open each report for the full list.</p> : null}</> : <p>{empty}</p>}</article>;
}

function changeCount(group: Record<string, unknown>) { return ["added", "removed", "changed"].reduce((total, key) => total + (typeof group[`total_${key}`] === "number" ? group[`total_${key}`] as number : array(group[key]).length), 0); }

async function fetchProduct(id: string, signal?: AbortSignal): Promise<Product> {
  const response = await fetch(`/api/extensions/${encodeURIComponent(id.trim())}`, { signal });
  const body = (await response.json()) as Product & { error?: string };
  if (!response.ok) throw new Error(String(body.error || "Extension not found in the catalog."));
  return body;
}

function chooseVersion(versions: Version[], preferred: string, index: number, exclude = "") {
  if (preferred) return versions.some((item) => String(item.version) === preferred && preferred !== exclude) ? preferred : "";
  const options = versions.map((item) => item.version || "").filter((item) => item && item !== exclude);
  return options[index] || options[0] || "";
}

function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function itemLabel(value: unknown) { const item = object(value); return String(item.summary || item.rule_id || item.path || item.name || value); }
function deltaValue(value: unknown) { const item = object(value); const display = (part: unknown) => part == null || part === "" ? "unknown" : String(part); return item.changed ? `${display(item.from)} → ${display(item.to)}` : item.to != null ? display(item.to) : item.from != null ? display(item.from) : "No change"; }
