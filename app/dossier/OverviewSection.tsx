import { reportScore } from "@/lib/reportScores";
import type { ReportVerdict } from "@/lib/reportVerdict";
import { ArrowRight } from "lucide-react";
import { coveragePresentation } from "@/lib/classificationContract";
import type { ReportScan } from "@/lib/reportContract";
import type { CapabilityRecord } from "@/app/dossier/CapabilitiesSection";
import { EvidenceGroup, type EvidenceGroupData } from "@/app/dossier/AlertsSection";
import styles from "./reportShell.module.css";

type Props = { onInspect?: (index: number) => void; decision: string; verdict?: ReportVerdict; scan: ReportScan; actionableGroups: EvidenceGroupData[]; noteGroups: EvidenceGroupData[]; capabilities: Record<string, CapabilityRecord>; onOpenAlerts: () => void; onOpenCapabilities: () => void };

export default function OverviewSection({ onInspect, decision, verdict, scan, actionableGroups, noteGroups, capabilities, onOpenAlerts, onOpenCapabilities }: Props) {
  const entries = Object.entries(capabilities);
  const coverage = coveragePresentation(scan);
  const complete = verdict?.complete ?? (scan.analysis_status === "complete" && coverage.percent === 100);
  return <div className={styles.evidenceOverview} id="overview">
    <div className={styles.decisionGrid}>
      <section aria-labelledby="report-findings-heading">
        <div className={styles.sectionHeading}>
          <h2 id="report-findings-heading">Why this outcome</h2>
          <button type="button" onClick={onOpenAlerts}>View all findings <ArrowRight size={15} /></button>
        </div>
        {actionableGroups.length ? actionableGroups.slice(0, 3).map((group, index) => (
          <button key={group.rule} type="button" className={styles.finding} data-finding={index}
            onClick={() => onInspect ? onInspect(index) : onOpenAlerts()}>
            <span>{group.severity} · {group.actionability} · {group.occurrences} occurrence{group.occurrences === 1 ? "" : "s"} · {group.locations.length} recorded location{group.locations.length === 1 ? "" : "s"}</span>
            <strong>{group.summary}</strong>
            <code>{group.locations.slice(0, 2).join(" · ") || "View evidence"}</code>
            <ArrowRight aria-hidden="true" size={16} />
          </button>
        )) : <div className={styles.noFindings}>
          <strong>{!complete ? "Analysis is not complete." : "No actionable findings were recorded."}</strong>
          <p>{!complete ? "An empty findings list does not establish that this release passed review. Check which files and analyzers completed." :
            decision === "allow" ? "The required checks completed. Review the observed capabilities against the extension’s purpose." : "Check the scan details and policy before installing."}</p>
        </div>}
      </section>
      <section className={styles.scores} aria-label="Security scores">
        <h2>Security scores</h2>
        <Score label="Operational risk" value={scan.risk_score} />
        <Score label="Malware evidence" value={scan.malware_score} />
        <p>Higher values need more attention. These are separate indices, not probabilities or guarantees of safety.</p>
        {!complete && <strong>Incomplete analysis · scores may omit evidence.</strong>}
      </section>
    </div>
    <section aria-labelledby="report-capabilities-heading">
      <div className={styles.sectionHeading}><div><span>Observed access</span><h2 id="report-capabilities-heading">Capabilities in this package</h2></div><button type="button" onClick={onOpenCapabilities}>Inspect capabilities <ArrowRight size={15} /></button></div>
      <p className={styles.sectionDescription}>Capabilities describe access, not malicious intent. Missing observations are not a guarantee of absence.</p>
      {entries.length ? <dl className={styles.capabilityList}>{entries.slice(0, 6).map(([key, value]) => <div key={key}><dt>{String(value.name || value.label || key).replaceAll("_", " ")}</dt><dd>{Array.isArray(value.evidence) ? `${value.evidence.length} recorded location${value.evidence.length === 1 ? "" : "s"}` : "Declared or detected in this package"}</dd></div>)}</dl> : <p className={styles.noCapability}>This scan did not record any capability families. Check coverage before interpreting this result.</p>}
    </section>
    {noteGroups.length ? <details className={styles.contextNotes}><summary>{noteGroups.length} contextual or hardening note{noteGroups.length === 1 ? "" : "s"}</summary><p>These observations did not independently require review under this scan’s policy.</p><div className="dossierRows">{noteGroups.slice(0, 3).map((group) => <EvidenceGroup key={group.rule} group={group} />)}</div>{noteGroups.length > 3 ? <button type="button" onClick={onOpenAlerts}>Read all {noteGroups.length} notes <ArrowRight size={15} /></button> : null}</details> : null}
  </div>;
}

function Score({ label, value }: { label: string; value: unknown }) {
  const score = reportScore(value);
  return <div className={styles.score}>
    <span>{label}</span><strong>{score === null ? "Not reported" : score + "/100"}</strong>
    {score !== null && <meter aria-label={label} min={0} max={100} value={score} />}
  </div>;
}
