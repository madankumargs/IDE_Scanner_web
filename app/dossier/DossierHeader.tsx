import ExtensionIdentity from "@/app/ExtensionIdentity";
import ReportActions from "@/app/ReportActions";
import Link from "next/link";
import { ArrowDown, CircleHelp, Info, ShieldCheck, ShieldX, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import type { ReportVerdict } from "@/lib/reportVerdict";
import type { ExtensionDossierData } from "@/lib/reportContract";
import { marketplaceLabel } from "./marketplaceLabel";
import styles from "./dossierHeader.module.css";

type Props = { highlight?: string; onInspect?: () => void; fileCount: number } & Pick<ExtensionDossierData, "id" | "version" | "extension" | "scan"> & { verdict: ReportVerdict };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function names(value: unknown) {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.trim())
    ? new Set<string>(value) : undefined;
}

function CoverageHint({ fileCount, scan, verdict }: Pick<Props, "fileCount" | "scan" | "verdict">) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const coverage = record(scan.analysis_coverage);
  const analyzed = names(coverage.analyzed_executable_files);
  const candidates = names(coverage.executable_candidates);
  const skipped = analyzed && candidates ? [...candidates].filter(path => !analyzed.has(path)).length : "Not reported";
  const completed = names(coverage.completed_required_providers) ?? new Set<string>();
  const excluded = new Set<string>();
  for (const source of [coverage.providers, scan.provider_coverage]) {
    for (const [name, entry] of Object.entries(record(source))) {
      const provider = record(entry);
      const status = String(provider.status ?? "").trim().toLowerCase();
      if (Number(provider.error_count) > 0 || (status && !["complete", "completed", "success"].includes(status))) excluded.add(name);
      else if (status) completed.add(name);
    }
  }
  const providers = [...completed].filter(name => !excluded.has(name)).map(name => name.replaceAll("_", " "));
  return <div className={styles.coverage} onMouseEnter={() => setOpen(true)}
    onMouseLeave={() => setOpen(false)} onBlur={() => setOpen(false)}
    onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}>
    <button type="button" aria-describedby={id} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}>
      Executable files · {verdict.coverageText} <Info size={13} aria-hidden="true" /><br />
      Required analyzers · {verdict.analyzerStatus}
    </button>
    <div id={id} role="tooltip" hidden={!open}>
      {analyzed ? "Executable files" : "Files"} analyzed: {analyzed?.size ?? fileCount} · Skipped: {skipped}<br />
      Completed analyzers: {providers.join(", ") || "Not reported"}
    </div>
  </div>;
}

export default function DossierHeader({ highlight, onInspect, id, version, extension, scan, verdict, fileCount }: Props) {
  const { decision, reason } = verdict;
  const VerdictIcon = { allow: ShieldCheck, review: TriangleAlert, block: ShieldX, incomplete: CircleHelp }[decision];
  const registry = marketplaceLabel(verdict.registry) || "Registry not reported";
  const nextTask = {
    allow: "Monitor this release", review: onInspect ? "Review strongest finding" : "Review findings",
    block: "Inspect blocking evidence", incomplete: "View analysis gaps",
  }[decision];
  const target = decision === "allow" ? "#report-workflow" : decision === "incomplete" ? "#coverage" : "#alerts";
  const explanation = highlight && verdict.complete && (decision === "review" || decision === "block")
    ? (decision === "block" ? "Block this release. " : "Review before installing. ") + highlight
    : reason;
  return <header className={`dossierMast ${styles.header}`}>
    <section className="dossierIdentityPanel">
      <ExtensionIdentity size="lg" eyebrow="Extension release report" id={id} version={version} name={extension.display_name} iconUrl={extension.icon_url} publisher={extension.publisher} verified={extension.publisher_verified} />
      <h1 className="reportTitle">{extension.display_name || id} <span>{version}</span></h1>
      <p className="dossierIdentityContext">{registry} · {extension.publisher || "Publisher not reported"}</p>
    </section>
    <section className={`dossierDecision ${decision} ${styles.outcome}`} aria-label="Security outcome" data-verdict={decision}>
      <CoverageHint scan={scan} fileCount={fileCount} verdict={verdict} />
      <strong><VerdictIcon size={21} aria-hidden="true" />{decision[0].toUpperCase() + decision.slice(1)}</strong>
      <p>{explanation}</p>
      <a className="button buttonDark" href={target} onClick={target === "#alerts" && onInspect ? event => { event.preventDefault(); onInspect(); } : undefined}>{nextTask} <ArrowDown size={15} aria-hidden="true" /></a>
    </section>
    <div className="reportHeaderActions">
      <Link className="button buttonQuiet" href={`/compare?extension=${encodeURIComponent(id)}&to=${encodeURIComponent(version)}&toScanId=${encodeURIComponent(String(scan.id || ""))}`}>Compare releases</Link>
      <ReportActions extensionId={id} version={version} scanId={scan.id} mode="utilities" />
    </div>
  </header>;
}
