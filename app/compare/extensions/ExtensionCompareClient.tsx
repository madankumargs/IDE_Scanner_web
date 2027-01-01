"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { comparisonHref, compareProvenance, validComparisonId, type ComparisonSelection, type ComparisonColumn } from "@/lib/extensionCompare";
import styles from "./compareExtensions.module.css";

type Result = { selection: ComparisonSelection; column: ComparisonColumn };

function lookupUrl(pin: ComparisonSelection) {
  return "/api/public/extension-compare?" + new URLSearchParams({
    id: pin.id, version: pin.version, scanId: pin.scanId, sha256: pin.sha256, registry: pin.registry, platform: pin.platform,
  });
}

function Column({ pin, remove, onLoaded }: { pin: ComparisonSelection; remove: () => void; onLoaded: (column: ComparisonColumn) => void }) {
  const [attempt, retry] = useState(0);
  const requestKey = JSON.stringify([pin, attempt]);
  const [outcome, setOutcome] = useState<{ key: string; column?: ComparisonColumn; error?: string } | null>(null);
  const column = outcome?.key === requestKey ? outcome.column : null;
  const error = outcome?.key === requestKey ? outcome.error : null;
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    fetch(lookupUrl(pin), { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || body.items?.length !== 1) throw new Error(body.error || "Exact scan unavailable.");
        if (active) {
          setOutcome({ key: requestKey, column: body.items[0].column });
          onLoaded(body.items[0].column);
        }
      })
      .catch(() => { if (active) setOutcome({ key: requestKey, error: "This exact published scan could not be loaded." }); })
      .finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [pin, requestKey, onLoaded]);
  return <article className={styles.column}>
    <header><h2>{column?.displayName || pin.id}</h2><p>{pin.id} · {pin.version}</p>
      <button type="button" onClick={remove}>Remove {pin.id}</button></header>
    {error ? <p role="alert">{error} <button type="button" onClick={() => retry(n => n + 1)}>Retry</button></p>
      : !column ? <p role="status">Loading published scan…</p> : <>
        <dl>
          <dt>Publisher</dt><dd>{column.publisher} · {column.publisherVerified === null ? "Identity verification unknown" : column.publisherVerified ? "Identity verified" : "Identity not verified"} (identity only)</dd>
          <dt>Registry</dt><dd>{pin.registry === "unknown" ? "Unknown" : pin.registry}</dd>
          <dt>Target platform</dt><dd>{pin.platform}</dd>
          <dt>Analyzed</dt><dd>{column.scannedAt || "Unknown"}</dd>
          <dt>Release freshness</dt><dd>{column.freshness.state === "unknown" ? "Unknown" : column.freshness.state === "current" ? "Matches latest listed release" : column.freshness.state === "newer_available" ? `Newer release listed: ${column.freshness.latestVersion}` : `Different latest release listed: ${column.freshness.latestVersion}`}</dd>
          <dt>Recorded verdict</dt><dd>{column.verdict || "Unknown"}{!column.assessmentCurrent ? " · historical or unconfirmed" : ""}</dd>
          <dt>Analysis status</dt><dd>{column.analysisStatus || "Unknown"}</dd>
          <dt>Reported coverage</dt><dd>{column.coveragePercent === null ? "Unknown" : `${column.coveragePercent}%`}</dd>
          <dt>Analyzer scope</dt><dd>{column.analysisStatus === "incomplete" || column.analysisStatus === "failed" || (column.coveragePercent !== null && column.coveragePercent < 100) ? "Incomplete" : "Full required analyzer scope unverified"}</dd>
          <dt>Scanner build</dt><dd>{column.scannerBuild || "Unknown"}</dd>
          <dt>Ruleset</dt><dd>{column.rulesetVersion || "Unknown"}</dd>
          <dt>Scan</dt><dd>{pin.scanId}</dd>
        </dl>
        {column.notice ? <p role="status">{column.notice.state}: {column.notice.note}</p> : null}
        {column.noticeAvailability !== "available" ? <p role="status">Notice status unavailable.</p> : null}
        <p role="status">Historical public evidence · {column.source}. Current assessment is unverified. Capability signals may be historical.</p>
        <h3>Capability signals</h3>
        <dl>{column.passport.categories.map(category => <div key={category.id}>
          <dt>{category.label}</dt><dd>{category.state === "observed" ? "Observed" : category.state === "not_observed" ? "Not observed" : "Unknown"}
            {category.signals.length ? <small>{category.signals.join(", ")}</small> : null}</dd>
        </div>)}</dl>
        <Link href={`/extensions/${encodeURIComponent(pin.id)}/versions/${encodeURIComponent(pin.version)}/scans/${encodeURIComponent(pin.scanId)}`}>Open exact scan (sign-in required)</Link>
      </>}
  </article>;
}

export default function ExtensionCompareClient({ initial, initialError }: { initial: ComparisonSelection[]; initialError: string }) {
  const [pins, setPins] = useState(initial);
  const [id, setId] = useState("");
  const [version, setVersion] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [message, setMessage] = useState(initialError);
  const [loading, setLoading] = useState(false);
  const [share, setShare] = useState("");
  const [columns, setColumns] = useState<Record<string, ComparisonColumn>>({});
  const onLoaded = useCallback((column: ComparisonColumn) => {
    setColumns(previous => ({ ...previous, [column.pin.scanId]: column }));
  }, []);
  const warnings = compareProvenance(pins.flatMap(pin => columns[pin.scanId] ? [columns[pin.scanId]] : []));

  function update(next: ComparisonSelection[]) {
    setPins(next);
    setColumns(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => next.some(pin => pin.scanId === id))));
    setResults([]);
    setShare("");
    const href = next.length >= 2 ? comparisonHref(next) : "/compare/extensions";
    window.history.replaceState(window.history.state, "", href);
  }
  async function search(event: React.FormEvent) {
    event.preventDefault();
    setResults([]);
    if (!validComparisonId(id.trim())) { setMessage("Enter a publisher.extension ID."); return; }
    setLoading(true);
    setMessage("");
    try {
      const query = new URLSearchParams({ id: id.trim(), version: version.trim() });
      const response = await fetch("/api/public/extension-compare?" + query, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Lookup failed.");
      setResults(body.items);
      if (!body.items.length) setMessage("No published scans found for this selection.");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "Lookup failed."); }
    finally { setLoading(false); }
  }
  function add(pin: ComparisonSelection) {
    if (pins.some(p => p.id.toLowerCase() === pin.id.toLowerCase())) { setMessage("Select a different extension."); return; }
    if (pins.length >= 3) return;
    update([...pins, pin]);
    setMessage("");
  }
  async function shareLink() {
    const url = new URL(comparisonHref(pins), window.location.origin).href;
    setShare(url);
    try { await navigator.clipboard.writeText(url); setMessage("Comparison link copied."); }
    catch { setMessage("Copy the comparison link below."); }
  }
  return <main className={styles.page}>
    <Link href="/registry">Back to registry</Link>
    <h1>Compare extensions</h1>
    <p>Select two or three published releases from different extensions. Each column is pinned to an exact scan. Missing signals remain unknown.</p>
    {pins.length < 3 ? <form onSubmit={search} className={styles.form}>
      <label>Extension ID<input value={id} onChange={e => setId(e.target.value)} placeholder="publisher.extension" required /></label>
      <label>Version (optional)<input value={version} onChange={e => setVersion(e.target.value)} placeholder="1.0.0" /></label>
      <button disabled={loading}>{loading ? "Searching…" : "Find published scans"}</button>
    </form> : null}
    {message ? <p role="status">{message}</p> : null}
    {results.length > 0 && pins.length < 3 ? <ul>{results.map(({ selection, column }) =>
      <li key={selection.scanId}>{column.displayName} · {selection.version} · {selection.registry} · {selection.platform} · {selection.scanId}{" "}
        <button type="button" onClick={() => add(selection)}>Add release</button></li>)}</ul> : null}
    {pins.length >= 2 ? <button type="button" onClick={() => void shareLink()}>Share comparison</button> : <p>Choose at least two extensions to share a comparison.</p>}
    {share ? <label>Comparison link<input readOnly value={share} onFocus={e => e.target.select()} /></label> : null}
    {warnings.length ? <aside role="status"><strong>Comparison limits</strong><ul>{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></aside> : null}
    <section className={styles.columns} aria-label="Selected extension scans">
      {pins.map(pin => <Column key={JSON.stringify(pin)} pin={pin} onLoaded={onLoaded} remove={() => update(pins.filter(p => p !== pin))} />)}
    </section>
    <p>Signals describe the recorded scan. Scanner and ruleset differences can affect interpretation.</p>
  </main>;
}
