"use client";

import { useState, type FormEvent } from "react";
import { parsePublicExtensionList } from "@/lib/publicExtensionList";
import { presentPublicResults, publicStatusLabels } from "@/lib/publicExtensionPresentation";
import type { PublicListResult } from "@/lib/publicExtensionResults";
import styles from "./checker.module.css";

export default function ExtensionListChecker() {
  const [text, setText] = useState("");
  const [results, setResults] = useState<PublicListResult[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { counts, ordered } = presentPublicResults(results);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setResults([]);
    try {
      if (!parsePublicExtensionList(text).length) {
        setError("Enter at least one extension and version.");
        return;
      }
    } catch {
      setError("Enter at most 30 lines.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/public/extension-list", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }), cache: "no-store",
      });
      const data = await response.json() as { results?: PublicListResult[]; error?: string };
      if (Array.isArray(data.results)) setResults(data.results);
      if (!response.ok) {
        setError(response.status === 429 ? "Rate limit reached. Try again in a minute." :
          data.error || "The analysis service is temporarily unavailable. Try again.");
      }
    } catch {
      setError("The lookup could not be completed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <form onSubmit={submit} className={styles.form}>
      <label htmlFor="extension-list">Extension versions</label>
      <p id="extension-format">One per line, in publisher.name@version format.</p>
      <textarea id="extension-list" aria-describedby="extension-format" value={text} rows={8}
        maxLength={16384} disabled={busy} placeholder="publisher.name@1.2.3"
        onChange={event => { setText(event.target.value); setResults([]); setError(""); }} />
      <button type="submit" disabled={busy}>{busy ? "Checking…" : "Check versions"}</button>
    </form>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div aria-live="polite" aria-busy={busy}>
      {results.length > 0 && <section className={styles.results}>
        <h2>Results</h2>
        <p>Unreviewed and unavailable results do not establish safety. Full reports may require sign-in.</p>
        <dl className={styles.counts} aria-label="Result counts">
          {(Object.keys(publicStatusLabels) as Array<PublicListResult["status"]>).map(status =>
            <div key={status}><dt>{publicStatusLabels[status]}</dt><dd>{counts[status]}</dd></div>)}
        </dl>
        <p>Results needing attention appear first. Line numbers refer to your pasted input.</p>
        <ol>
          {ordered.map(result => <li key={result.line}>
            <strong>Line {result.line}{result.extension && result.version ? ` · ${result.extension}@${result.version}` : ""}</strong>
            <span>{publicStatusLabels[result.status]}</span>
            {result.artifact && <small>Published artifact · {result.artifact.registry === "vs-marketplace" ? "VS Code Marketplace" : "Open VSX"} · {result.artifact.targetPlatform} · SHA-256 <code>{result.artifact.sha256}</code></small>}
            {result.canonicalExtension && result.canonicalExtension !== result.extension &&
              <span>Published name · {result.canonicalExtension}</span>}
            <p>{result.reason}</p>
            {result.analyzedAt && Number.isFinite(Date.parse(result.analyzedAt)) &&
              <small>Analyzed · {new Date(result.analyzedAt).toLocaleDateString()}</small>}
            {result.historyUnavailable && <small>Historical analysis could not be checked.</small>}
            {result.lastAnalyzed && <small>Requested version has no completed analysis. Last analyzed version · {result.lastAnalyzed.version}
              {Number.isFinite(Date.parse(result.lastAnalyzed.scannedAt)) && ` · ${new Date(result.lastAnalyzed.scannedAt).toLocaleDateString()}`}
              {!result.lastAnalyzed.assessmentCurrent && " · Historical assessment has a notice or could not be verified"}
              {result.lastAnalyzed.report && <> · <a href={result.lastAnalyzed.report}>Open historical report</a></>}
            </small>}
            {result.report && <a href={result.report}>Open report</a>}
          </li>)}
        </ol>
      </section>}
    </div>
  </>;
}
