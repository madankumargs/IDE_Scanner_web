import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { coveragePresentation } from "@/lib/classificationContract";
import { reportScore } from "@/lib/reportScores";
import { reportVerdict, type ReportVerdict } from "@/lib/reportVerdict";
import type { ReportScan } from "@/lib/reportContract";
import type { CapabilityRecord } from "@/app/dossier/CapabilitiesSection";
import { EvidenceGroup, type EvidenceGroupData } from "@/app/dossier/AlertsSection";
import OverviewFinding from "./OverviewFinding";
import polish from "./overviewPolish.module.css";
import styles from "./reportShell.module.css";

type Props = {
  inspectRequest?: number;
  onInspect?: (index: number) => void;
  decision: string;
  verdict?: ReportVerdict;
  scan: ReportScan;
  actionableGroups: EvidenceGroupData[];
  noteGroups: EvidenceGroupData[];
  capabilities: Record<string, CapabilityRecord>;
  onOpenAlerts: () => void;
  onOpenCapabilities: () => void;
};

export default function OverviewSection({
  inspectRequest = 0,
  onInspect,
  decision: fallbackDecision,
  verdict,
  scan,
  actionableGroups,
  noteGroups,
  capabilities,
  onOpenAlerts,
  onOpenCapabilities,
}: Props) {
  const entries = Object.entries(capabilities);
  const coverage = coveragePresentation(scan);
  const result = verdict ?? reportVerdict(
    scan,
    String(scan.extension_id || ""),
    String(scan.version || ""),
    scan.registry,
    undefined,
    actionableGroups,
  );
  const decision = result.decision || fallbackDecision;
  const complete = result.complete;

  return <div className={styles.evidenceOverview} id="overview">
    <div className={styles.decisionGrid}>
      <section data-report-section="alerts" tabIndex={-1} aria-labelledby="report-findings-heading">
        <div className={styles.sectionHeading}>
          <h2 id="report-findings-heading">Why this outcome</h2>
          {(actionableGroups.length > 0 || noteGroups.length > 0) && (
            <button type="button" onClick={onOpenAlerts}>View all findings <ArrowRight size={15} /></button>
          )}
        </div>
        {actionableGroups.length ? actionableGroups.slice(0, 3).map((group, index) => (
          <OverviewFinding
            key={index === 0 ? `${group.rule}:${inspectRequest}` : group.rule}
            group={group}
            index={index}
            inspect={index === 0 && inspectRequest > 0}
            onInspect={onInspect}
          />
        )) : <div className={styles.noFindings}>
          <strong>{!complete ? "Analysis is not complete." : "No actionable findings were recorded."}</strong>
          <p>{!complete
            ? "An empty findings list does not establish that this release passed review. Check which files and analyzers completed."
            : decision === "allow"
              ? "The required checks completed. Review the observed capabilities against the extension’s purpose."
              : "Check the scan details and policy before installing."}</p>
        </div>}
      </section>
      <section className={styles.scores} aria-label="Security scores">
        <h2>Security scores</h2>
        <Score high={80} detail="Priority for reviewing operational risks in the package." label="Operational risk" value={scan.risk_score} />
        <Score high={90} detail="Strength of signals associated with malicious behavior." label="Malware evidence" value={scan.malware_score} />
        <p>Higher values need more attention. These are separate indices, not probabilities or guarantees of safety.</p>
        {!complete && <strong>Incomplete analysis · scores may omit evidence.</strong>}
      </section>
    </div>

    <section data-report-section="capabilities" tabIndex={-1} aria-labelledby="report-capabilities-heading">
      <div className={styles.sectionHeading}>
        <div><span>Observed access</span><h2 id="report-capabilities-heading">Capabilities in this package</h2></div>
        <button type="button" onClick={onOpenCapabilities}>Inspect capabilities <ArrowRight size={15} /></button>
      </div>
      <p className={styles.sectionDescription}>Capabilities describe access, not malicious intent. Missing observations are not a guarantee of absence.</p>
      {entries.length ? <dl className={styles.capabilityList}>{entries.slice(0, 6).map(([key, value]) => (
        <div key={key}>
          <dt>{String(value.name || value.label || key).replaceAll("_", " ")}</dt>
          <dd>{Array.isArray(value.evidence) ? `${value.evidence.length} recorded location${value.evidence.length === 1 ? "" : "s"}` : "Declared or detected in this package"}</dd>
        </div>
      ))}</dl> : <p className={styles.noCapability}>This scan did not record any capability families. Findings above may still describe behavior. <a href="#coverage">Check scan coverage</a>.</p>}
    </section>

    {noteGroups.length ? <details className={styles.contextNotes}>
      <summary>{noteGroups.length} contextual or hardening note{noteGroups.length === 1 ? "" : "s"}</summary>
      <p>These observations did not independently require review under this scan’s policy.</p>
      <div className="dossierRows">{noteGroups.slice(0, 3).map(group => <EvidenceGroup key={group.rule} group={group} />)}</div>
      {noteGroups.length > 3 && <button type="button" onClick={onOpenAlerts}>Read all {noteGroups.length} notes <ArrowRight size={15} /></button>}
    </details> : null}

    <details className={styles.diagnostics}>
      <summary>Analysis details</summary>
      <p>{coverage.providerDetail}. {result.coverageText} executable-file coverage. Policy result: {decision}.</p>
      <p>Scanner measurements describe this static analysis only. They are not probabilities or guarantees of safety; runtime behavior and future releases are outside this report.</p>
    </details>
  </div>;
}

function Score({ label, value, detail, high }: { label: string; value: unknown; detail: string; high: number }) {
  const score = reportScore(value);
  // Display bands guide triage only and never determine the verdict.
  const band = score === null ? "missing" : score >= high ? "high" : score >= 60 ? "mid" : "low";
  const tooltip = useId();
  const track = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const target = track.current;
    if (!target || score === null || typeof IntersectionObserver === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    target.dataset.appearance = "pending";
    const observer = new IntersectionObserver(items => {
      if (!items.some(item => item.isIntersecting)) return;
      target.dataset.appearance = "seen";
      observer.disconnect();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [score]);

  return <div ref={track} className={polish.score} data-score-band={band}
    tabIndex={0} role="group" aria-label={label} aria-describedby={tooltip}
    onMouseEnter={() => setDismissed(false)} onFocus={() => setDismissed(false)}
    onKeyDown={event => { if (event.key === "Escape") setDismissed(true); }}>
    <span>{label}</span>
    <strong>{score === null ? "Not reported" : `${band} · ${score}/100`}</strong>
    <div className={polish.track}>{score !== null && <meter aria-label={label} min={0} max={100} value={score} />}</div>
    <span role="tooltip" id={tooltip} hidden={dismissed}>
      {detail} Low below 60, mid from 60 to below {high}, high from {high} to 100. These bands describe the score only.
    </span>
  </div>;
}
