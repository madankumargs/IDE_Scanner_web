import { reportAction } from "./reportAction";
import ReleaseIdentity from "@/app/extensions/ReleaseIdentity";
import ui from "@/app/extensions/release.module.css";
import { reportSummary } from "@/app/registry/reportSummary";
import ReportActions from "@/app/ReportActions";
import Link from "next/link";
import { ArrowDown, Info } from "lucide-react";
import { useId, useState } from "react";
import type { ReportVerdict } from "@/lib/reportVerdict";
import type { ExtensionDossierData } from "@/lib/reportContract";
import { marketplaceLabel } from "./marketplaceLabel";
import styles from "./dossierHeader.module.css";

type Props = Pick<ExtensionDossierData, "id" | "version" | "extension" | "scan"> & {
  actionableCount?: number;
  capabilityCount?: number;
  fileCount: number;
  verdict: ReportVerdict;
  highlight?: string;
  onInspect?: () => void;
};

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
  return <div className={styles.coverage} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onBlur={() => setOpen(false)} onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}>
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

export default function DossierHeader({
  id,
  version,
  extension,
  scan,
  actionableCount = 0,
  capabilityCount = 0,
  fileCount,
  verdict,
  highlight,
  onInspect,
}: Props) {
  const decision = verdict.decision;
  const action = reportAction({ decision, actionableCount, capabilityCount });
  const label = decision[0].toUpperCase() + decision.slice(1);
  const explanation = highlight && verdict.complete && (decision === "review" || decision === "block")
    ? (decision === "block" ? "Block this release. " : "Review before installing. ") + highlight
    : verdict.reason;
  return (
    <header className={`${ui.cover} ${styles.header}`}>
      <div className="gr:min-w-0">
        <ReleaseIdentity extension={extension} id={id} version={version} label="Extension release report"
          sourceLabel={marketplaceLabel(verdict.registry) || "Registry not reported"} />
        <div className={ui.tools}>
          <Link
            href={`/compare?extension=${encodeURIComponent(id)}&to=${encodeURIComponent(version)}&toScanId=${encodeURIComponent(String(scan.id || ""))}`}
          >
            Compare releases
          </Link>
          <ReportActions extensionId={id} version={version} scanId={scan.id} mode="utilities" />
        </div>
      </div>
      <section className={ui.decision} data-state={decision} aria-label="Security outcome">
        <div className={ui.eyebrow}>Scan result</div>
        <strong>{label}</strong>
        <CoverageHint fileCount={fileCount} scan={scan} verdict={verdict} />
        <p>{reportSummary(explanation)}</p>
        <a className={ui.primary} href={action.href} onClick={action.href === "#alerts" && onInspect ? (event) => { event.preventDefault(); onInspect(); } : undefined}>
          {action.label} <ArrowDown size={15} aria-hidden="true" />
        </a>
      </section>
    </header>
  );
}
