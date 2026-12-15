"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BadgeCheck,
  ChevronRight,
  FileText,
  Fingerprint,
  FolderTree,
  GitCompareArrows,
  LockKeyhole,
  Package,
  Radar,
  ShieldCheck,
  Terminal,
  UserRound,
  Waypoints,
} from "lucide-react";
import ReportActions from "@/app/ReportActions";
import DossierHeader from "@/app/dossier/DossierHeader";
import DossierNavigation from "@/app/dossier/DossierNavigation";
import DependenciesSection from "@/app/dossier/DependenciesSection";
import CapabilitiesSection, {
  normalizeCapabilities,
} from "@/app/dossier/CapabilitiesSection";
import FilesSection from "@/app/dossier/FilesSection";
import PublisherSection from "@/app/dossier/PublisherSection";
import VersionsSection from "@/app/dossier/VersionsSection";
import CoverageSection from "@/app/dossier/CoverageSection";
import ReadmeSection from "@/app/dossier/ReadmeSection";
import ProvenanceSection from "@/app/dossier/ProvenanceSection";
import RawEvidenceSection from "@/app/dossier/RawEvidenceSection";
import AlertsSection from "@/app/dossier/AlertsSection";
import ChangesSection from "@/app/dossier/ChangesSection";
import OverviewSection from "@/app/dossier/OverviewSection";
import EvidenceIntelligenceReport from "@/app/EvidenceIntelligenceReport";
import { benchmarkValidation } from "@/lib/benchmarkLookup";
import {
  coveragePresentation,
  displayedDecision,
  requiresReview,
} from "@/lib/classificationContract";
import type {
  ExtensionDossierData,
  ReportFinding,
  ReportObject,
} from "@/lib/reportContract";
import ui from "@/app/extensions/release.module.css";
import reportStyles from "@/app/dossier/reportShell.module.css";

type Section =
  | "overview"
  | "readme"
  | "changes"
  | "alerts"
  | "capabilities"
  | "dependencies"
  | "files"
  | "versions"
  | "publisher"
  | "provenance"
  | "coverage"
  | "raw";
type Props = { data: ExtensionDossierData };

const sections: Array<{ id: Section; label: string; icon: typeof Radar }> = [
  { id: "overview", label: "Overview", icon: Radar },
  { id: "readme", label: "README", icon: FileText },
  { id: "changes", label: "What changed", icon: GitCompareArrows },
  { id: "alerts", label: "Findings", icon: AlertTriangle },
  { id: "capabilities", label: "Capabilities", icon: Waypoints },
  { id: "dependencies", label: "Dependencies", icon: Package },
  { id: "files", label: "Files", icon: FolderTree },
  { id: "versions", label: "Versions", icon: GitCompareArrows },
  { id: "publisher", label: "Publisher", icon: UserRound },
  { id: "provenance", label: "Provenance", icon: Fingerprint },
  { id: "coverage", label: "Coverage", icon: ShieldCheck },
  { id: "raw", label: "Scanner data", icon: Terminal },
];

export default function AnalysisReport({ data, signedIn = false }: Props & { signedIn?: boolean }) {
  const {
    id,
    version,
    extension,
    versions,
    scan,
    findings,
    files,
    dependencies,
  } = data;
  const [active, setActive] = useState<Section>("overview");
  const decision = displayedDecision(scan);
  const capabilities = normalizeCapabilities(scan.capabilities);
  const grouped = useMemo(() => groupFindings(findings), [findings]);
  const actionableGroups = grouped.filter((group) =>
    requiresReview(group.actionability),
  );
  const lowGroups = grouped.filter((group) => group.actionability === "low");
  const contextualGroups = grouped.filter(
    (group) => group.actionability === "contextual",
  );
  const validation =
    scan.scan_purpose === "benchmark"
      ? benchmarkValidation(id, version, String(scan.artifact_sha256 || ""))
      : null;
  const coverage = coveragePresentation(scan);
  const badgeCount = (section: Section) =>
    section === "alerts"
      ? actionableGroups.length + lowGroups.length
      : section === "capabilities"
        ? Object.keys(capabilities).length
        : section === "dependencies"
          ? dependencies.length
          : section === "files"
            ? files.length
            : section === "versions"
              ? versions.length
              : 0;
  useEffect(() => {
    const selectHash = () => {
      const section = window.location.hash.slice(1) as Section;
      if (sections.some((item) => item.id === section)) {
        setActive(section);
        window.requestAnimationFrame(focusEvidencePanel);
      }
    };
    selectHash();
    window.addEventListener("hashchange", selectHash);
    return () => window.removeEventListener("hashchange", selectHash);
  }, []);
  return (
    <main>
      <div className={ui.report}>
      <Link
        className={ui.back}
        href={`/extensions/${encodeURIComponent(id)}`}
      >
        Back to extension profile
      </Link>
      <DossierHeader id={id} version={version} extension={extension} scan={scan}
        actionableCount={actionableGroups.length} capabilityCount={Object.keys(capabilities).length} />
      <section className={ui.figures} aria-label="Scan summary">
        <article><span>Actionable findings</span><strong>{actionableGroups.length}</strong></article>
        <article><span>Contextual notes</span><strong>{lowGroups.length + contextualGroups.length}</strong></article>
        <article><span>Files listed</span><strong>{files.length}</strong></article>
        <article><span>Dependencies listed</span><strong>{dependencies.length}</strong></article>
        <article><span>{coverage.label}</span><strong>{coverage.percent}%</strong></article>
      </section>
      <details className={ui.limits}>
        <summary><LockKeyhole size={14} aria-hidden="true" /> Scan details & limits <span>Saved scan report</span></summary>
        <p>This report describes the package downloaded for this scan. Its results stay available here when later scans run. Static analysis cannot confirm how an extension behaves at runtime.</p>
        <dl><div><dt>Scan ID</dt><dd><code>{String(scan.id || "Not reported")}</code></dd></div><div><dt>Package SHA-256</dt><dd><code>{String(scan.artifact_sha256 || "Not reported")}</code></dd></div><div><dt>Analysis</dt><dd>{scan.analysis_status} · {coverage.providerDetail}</dd></div></dl>
      </details>
      </div>
      <div className={`dossierPage productReportPage ${reportStyles.shell}`}>
      {validation ? (
        <Link className="dossierValidated" href="/benchmark">
          <span className="dossierValidatedMark">
            <BadgeCheck aria-hidden="true" />
          </span>
          <div>
            <span>Scanner regression test</span>
            <strong>
              This package is included in the scanner’s regression tests.
            </strong>
            <p>
              The package hash matches a {validation.classification.replaceAll("-", " ")} test case.
              The result above comes from this scan, not from its test label.
            </p>
          </div>
          <ChevronRight aria-hidden="true" />
        </Link>
      ) : null}
      <div className={`dossierLayout ${reportStyles.layout}`}>
        <DossierNavigation
          items={sections}
          active={active}
          count={badgeCount}
          onSelect={(section) => {
            setActive(section);
            window.history.pushState(null, "", `#${section}`);
            window.requestAnimationFrame(focusEvidencePanel);
          }}
        />
        <section id="report-evidence" className="dossierContent" tabIndex={-1} aria-label={sections.find((section) => section.id === active)?.label}>
          {active === "overview" ? (
            <OverviewSection
              decision={decision}
              scan={scan}
              actionableGroups={actionableGroups}
              noteGroups={[...lowGroups, ...contextualGroups]}
              capabilities={capabilities}
              onOpenAlerts={() => {
                setActive("alerts");
                window.history.pushState(null, "", "#alerts");
                window.requestAnimationFrame(focusEvidencePanel);
              }}
              onOpenCapabilities={() => {
                setActive("capabilities");
                window.history.pushState(null, "", "#capabilities");
                window.requestAnimationFrame(focusEvidencePanel);
              }}
            />
          ) : null}
          {active === "readme" ? (
            <ReadmeSection
              id={id}
              version={version}
              scanId={String(scan.id || "")}
              files={files}
            />
          ) : null}
          {active === "changes" ? (
            <ChangesSection id={id} current={version} scanId={scan.id} versions={versions} />
          ) : null}
          {active === "alerts" ? (
            <AlertsSection
              analysisComplete={scan.analysis_status === "complete"}
              actionableGroups={actionableGroups}
              lowGroups={lowGroups}
              contextualGroups={contextualGroups}
            />
          ) : null}
          {active === "capabilities" ? (
            <CapabilitiesSection capabilities={capabilities} />
          ) : null}
          {active === "dependencies" ? (
            <DependenciesSection dependencies={dependencies} />
          ) : null}
          {active === "files" ? (
            <FilesSection
              id={id}
              version={version}
              scanId={String(scan.id || "")}
              files={files}
            />
          ) : null}
          {active === "versions" ? (
            <VersionsSection versions={versions} current={version} />
          ) : null}
          {active === "publisher" ? (
            <PublisherSection extension={extension} files={files} />
          ) : null}
          {active === "provenance" ? <ProvenanceSection scan={scan} /> : null}
          {active === "coverage" ? <CoverageSection scan={scan} /> : null}
          {active === "raw" ? (
            <RawEvidenceSection scan={scan} findings={findings} />
          ) : null}
        </section>
      </div>
      <section id="report-workflow" className={reportStyles.workflow} aria-label="Continue this release review">
        <div><span>Next step</span><h2>Manage this extension for your team</h2><p>Choose whether your team can use this version, then monitor it for updates.</p></div>
        <ReportActions extensionId={id} version={version} scanId={scan.id} mode="workflow" />
      </section>
      <section className="productReportAssistant" aria-label="Optional reviewer guide">
        <EvidenceIntelligenceReport
          extensionId={id}
          version={version}
          scanId={String(scan.id || "")}
          signedIn={signedIn}
        />
      </section>
      </div>
    </main>
  );
}

function focusEvidencePanel() {
  const panel = document.getElementById("report-evidence");
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: "start" });
}

type Group = {
  rule: string;
  summary: string;
  severity: string;
  count: number;
  occurrences: number;
  locations: string[];
  actionability: string;
  evidenceClasses: string[];
};
function groupFindings(findings: ReportFinding[]): Group[] {
  const groups = new Map<string, Group>();
  for (const item of findings) {
    const rule = String(item.rule_id || "observed-capability");
    const current = groups.get(rule);
    const findingSeverity = normalizedSeverity(
      String(item.effective_severity || item.severity || "INFO"),
    );
    const actionability = String(item.actionability || "contextual");
    const evidenceClass = String(
      item.evidence_class ||
        (item.evidence as ReportObject | undefined)?.evidence_class ||
        "weak",
    );
    const locations = Array.isArray(item.file_refs)
      ? item.file_refs.map(String)
      : [];
    if (current) {
      current.count += 1;
      current.occurrences += findingOccurrences(item, locations);
      current.severity =
        severityRank(findingSeverity) > severityRank(current.severity)
          ? findingSeverity
          : current.severity;
      current.actionability =
        actionabilityRank(actionability) >
        actionabilityRank(current.actionability)
          ? actionability
          : current.actionability;
      for (const location of locations)
        if (!current.locations.includes(location))
          current.locations.push(location);
      current.count = current.locations.length || current.count;
      if (!current.evidenceClasses.includes(evidenceClass))
        current.evidenceClasses.push(evidenceClass);
    } else
      groups.set(rule, {
        rule,
        summary: String(
          item.summary || item.evidence_summary || rule.replaceAll("-", " "),
        ),
        severity: findingSeverity,
        count: locations.length || 1,
        occurrences: findingOccurrences(item, locations),
        locations,
        actionability,
        evidenceClasses: [evidenceClass],
      });
  }
  return [...groups.values()].sort(
    (a, b) =>
      actionabilityRank(b.actionability) - actionabilityRank(a.actionability) ||
      severityRank(b.severity) - severityRank(a.severity) ||
      b.count - a.count,
  );
}
function findingOccurrences(item: ReportFinding, locations: string[]) {
  const count = Number((item.evidence as ReportObject | undefined)?.occurrence_count);
  return Number.isFinite(count) && count > 0 ? count : Math.max(1, locations.length);
}
function normalizedSeverity(value: string) {
  return ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].includes(
    value.toUpperCase(),
  )
    ? value.toUpperCase()
    : "INFO";
}
function severityRank(value: string) {
  return (
    (
      { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 } as Record<
        string,
        number
      >
    )[value] || 0
  );
}
function actionabilityRank(value: string) {
  return (
    (
      { block: 5, investigate: 4, review: 3, low: 2, contextual: 1 } as Record<
        string,
        number
      >
    )[value] || 1
  );
}
