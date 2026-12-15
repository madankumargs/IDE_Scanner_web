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
import DecisionTree from "@/app/dossier/DecisionTree";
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
  requiresReview,
} from "@/lib/classificationContract";
import { reportVerdict } from "@/lib/reportVerdict";
import type {
  ExtensionDossierData,
  ReportFinding,
  ReportObject,
} from "@/lib/reportContract";
import ui from "@/app/extensions/release.module.css";
import reportStyles from "@/app/dossier/reportShell.module.css";

import { reportTarget, scrollReport, visibleOverview, type Section, type Target } from "./dossier/reportNavigation";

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
  const [target, setTarget] = useState<Target | null>(null);
  const active = target?.section ?? "overview";
  const [highlight, setHighlight] = useState<Section>("overview");
  const [inspectRequest, setInspectRequest] = useState(0);
  const capabilities = normalizeCapabilities(scan.capabilities);
  const grouped = useMemo(() => groupFindings(findings), [findings]);
  const actionableGroups = grouped.filter((group) =>
    requiresReview(group.actionability),
  );
  const verdict = reportVerdict(scan, id, version, extension.registry, files.length, actionableGroups);
  const decision = verdict.decision;
  const lowGroups = grouped.filter((group) => group.actionability === "low");
  const contextualGroups = grouped.filter(
    (group) => group.actionability === "contextual",
  );
  const validation =
    scan.scan_purpose === "benchmark"
      ? benchmarkValidation(id, version, String(scan.artifact_sha256 || ""))
      : null;
  const coverage = coveragePresentation(scan);
  function navigate(hash: string) {
    const next = reportTarget(hash);
    if (!next) return;
    if (window.location.hash !== "#" + hash) window.history.pushState(null, "", "#" + hash);
    setInspectRequest(0);
    setHighlight(next.preview ?? next.section);
    setTarget(next);
  }
  function reviewStrongest() {
    if (window.location.hash !== "#overview-alerts") window.history.pushState(null, "", "#overview-alerts");
    setTarget({ section: "overview", preview: "alerts" });
    setHighlight("alerts");
    setInspectRequest(n => n + 1);
  }
  const stats = [
    ["actionable", "Actionable findings", actionableGroups.length],
    ["notes", "Contextual notes", lowGroups.length + contextualGroups.length],
    ["files", "Files listed", files.length],
    ["dependencies", "Dependencies listed", dependencies.length],
    ["coverage", coverage.label, verdict.coverageText],
  ] as const;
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
      const next = reportTarget(window.location.hash.slice(1));
      if (!next) return;
      setInspectRequest(0);
      setHighlight(next.preview ?? next.section);
      setTarget(next);
    };
    if (window.location.hash) selectHash();
    window.addEventListener("hashchange", selectHash);
    window.addEventListener("popstate", selectHash);
    return () => {
      window.removeEventListener("hashchange", selectHash);
      window.removeEventListener("popstate", selectHash);
    };
  }, []);

  useEffect(() => {
    if (!target || inspectRequest) return;
    const panel = document.getElementById("report-evidence");
    if (!panel) return;
    const group = document.getElementById("evidence-" + target.evidence);
    if (group instanceof HTMLDetailsElement) {
      group.open = true;
      scrollReport(group.querySelector<HTMLElement>(".ds-evidence-locations code, summary + div code") ?? group.querySelector("summary") ?? panel, "center");
      return;
    }
    const preview = target.preview && panel.querySelector<HTMLElement>('[data-report-section="' + target.preview + '"]');
    scrollReport(preview || panel);
  }, [target, inspectRequest]);

  useEffect(() => {
    if (active !== "overview") return;
    const findings = document.querySelector('[data-report-section="alerts"]');
    const capabilitiesPanel = document.querySelector('[data-report-section="capabilities"]');
    if (!findings || !capabilitiesPanel) return;
    const track = () => {
      if (window.location.hash === "#report-workflow") return;
      const section = visibleOverview(findings.getBoundingClientRect().top,
        capabilitiesPanel.getBoundingClientRect().top, 120);
      setHighlight(section);
      const hash = section === "overview" ? "overview" : "overview-" + section;
      if (window.location.hash !== "#" + hash && (section !== "overview" || window.location.hash))
        window.history.replaceState(window.history.state, "", "#" + hash);
    };
    window.addEventListener("scroll", track, { passive: true });
    return () => window.removeEventListener("scroll", track);
  }, [active]);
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
        actionableCount={actionableGroups.length} capabilityCount={Object.keys(capabilities).length}
        fileCount={files.length} verdict={verdict}
        highlight={decision !== "block" || actionableGroups[0]?.actionability === "block" ? actionableGroups[0]?.summary : undefined}
        onInspect={actionableGroups.length ? reviewStrongest : undefined} />
      <section className={ui.figures} aria-label="Scan summary">
        {stats.map(([key, label, count]) => (
          <button type="button" key={key} aria-controls="report-evidence"
            aria-pressed={(target?.filter ?? active) === key}
            data-warning={key === "actionable" && count > 0}
            onClick={() => navigate(key)}>
            <span>{label}</span><strong>{count}</strong>
          </button>
        ))}
      </section>
      <details className={ui.limits}>
        <summary><LockKeyhole size={14} aria-hidden="true" /> Scan details & limits <span>Saved scan report</span></summary>
        <p>This report describes the package downloaded for this scan. Its results stay available here when later scans run. Static analysis cannot confirm how an extension behaves at runtime.</p>
        <DecisionTree verdict={verdict} groups={actionableGroups.length} />
        <dl aria-label="Scan provenance">{[
          ["Extension ID", scan.extension_id],
          ["Version", scan.version],
          ["Registry", verdict.registry],
          ["Scan ID", scan.id],
          ["Package SHA-256", scan.artifact_sha256],
          ["Scan timestamp", scan.scanned_at || scan.created_at],
          ["Engine version", scan.scanner_version],
          ["Engine build", scan.scanner_build],
          ["Ruleset", scan.ruleset_version],
        ].map(([label, value]) => <div key={String(label)}><dt>{String(label)}</dt><dd><code>{String(value || "Not reported")}</code></dd></div>)}</dl>
      </details>
      </div>
      <div className={reportStyles.shell}>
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
      <div className={reportStyles.dossierLayout}>
        <DossierNavigation
          items={sections}
          active={highlight}
          count={badgeCount}
          onSelect={navigate}
        />
        <section id="report-evidence" className={reportStyles.panel} tabIndex={-1} aria-label={sections.find((section) => section.id === active)?.label}>
          {target?.filter && <button type="button" className={reportStyles.filterChip} onClick={() => navigate("alerts")}>
            {target.filter === "notes" ? "Contextual notes" : "Actionable findings"} · Clear filter ×
          </button>}
          {active === "overview" ? (
            <OverviewSection
              inspectRequest={inspectRequest}
              onInspect={index => navigate("evidence-" + index)}
              decision={decision}
              verdict={verdict}
              scan={scan}
              actionableGroups={actionableGroups}
              noteGroups={[...lowGroups, ...contextualGroups]}
              capabilities={capabilities}
              onOpenAlerts={() => navigate("alerts")}
              onOpenCapabilities={() => navigate("capabilities")}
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
              filter={target?.filter}
              analysisComplete={verdict.complete}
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
            <VersionsSection id={id} versions={versions} current={version} />
          ) : null}
          {active === "publisher" ? (
            <PublisherSection extension={extension} files={files} />
          ) : null}
          {active === "provenance" ? <ProvenanceSection scan={scan} /> : null}
          {active === "coverage" ? <CoverageSection verdict={verdict} scan={scan} /> : null}
          {active === "raw" ? (
            <RawEvidenceSection scan={scan} findings={findings} />
          ) : null}
        </section>
      </div>
      <section id="report-workflow" className={reportStyles.workflow} aria-label="Continue this release review">
        <div><span>Next step</span><h2>Manage this extension for your team</h2><p>Record a decision or watch for updates.</p></div>
        <ReportActions extensionId={id} version={version} scanId={scan.id} mode="workflow" />
      </section>
      <section aria-label="Optional reviewer guide">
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

type Group = {
  snippet?: string;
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
    const excerpt = (item.evidence as ReportObject | undefined)?.snippet;
    const snippet = typeof excerpt === "string" && excerpt.trim() ? excerpt :
      typeof item.evidence_summary === "string" ? item.evidence_summary : undefined;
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
      if (actionabilityRank(actionability) > actionabilityRank(current.actionability) ||
          (actionability === current.actionability && severityRank(findingSeverity) > severityRank(current.severity))) {
        current.snippet = snippet;
        current.summary = String(item.summary || item.evidence_summary || rule.replaceAll("-", " "));
        current.locations = [...new Set([...locations, ...current.locations])];
      }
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
        snippet,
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
      a.rule.localeCompare(b.rule),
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
