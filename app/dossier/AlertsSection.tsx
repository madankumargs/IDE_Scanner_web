import { ChevronRight, CircleCheck } from "lucide-react";
import DossierSectionHead from "@/app/dossier/DossierSectionHead";

export type EvidenceGroupData = { snippet?: string; rule: string; summary: string; severity: string; count: number; occurrences: number; locations: string[]; actionability: string; evidenceClasses: string[] };

export default function AlertsSection({ actionableGroups, lowGroups, contextualGroups, filter, analysisComplete = true }: { filter?: "actionable" | "notes"; actionableGroups: EvidenceGroupData[]; lowGroups: EvidenceGroupData[]; contextualGroups: EvidenceGroupData[]; analysisComplete?: boolean }) {
  return <>
    <DossierSectionHead eyebrow="Findings" title="Findings, grouped by behavior" detail="Repeated findings are grouped together. Open a group to inspect its file locations and scanner details." />
    {filter === "notes" ? (lowGroups.length + contextualGroups.length ? null : <Empty text="No contextual notes were recorded." />) : actionableGroups.length ? <div className="dossierRows">{actionableGroups.map((group, index) => <EvidenceGroup index={index} key={group.rule} group={group} />)}</div> : <Empty text={analysisComplete ? "No findings require review under this scan’s policy." : "Analysis did not complete. An empty findings list is not an approval result."} />}
    {filter !== "actionable" && lowGroups.length ? <details open={filter === "notes"} className="contextEvidence"><summary>{lowGroups.length} low-severity hardening note{lowGroups.length === 1 ? "" : "s"} — visible but non-blocking</summary><div className="dossierRows">{lowGroups.map((group) => <EvidenceGroup key={group.rule} group={group} />)}</div></details> : null}
    {filter !== "actionable" && contextualGroups.length ? <details open={filter === "notes"} className="contextEvidence"><summary>{contextualGroups.length} contextual behavior group{contextualGroups.length === 1 ? "" : "s"} — did not independently trigger review</summary><div className="dossierRows">{contextualGroups.map((group) => <EvidenceGroup key={group.rule} group={group} />)}</div></details> : null}
  </>;
}

export function EvidenceGroup({ group, index }: { group: EvidenceGroupData; index?: number }) {
  return <details className="ds-evidence" id={index === undefined ? undefined : "evidence-" + index}><summary><span className={`ds-pill ${pillVariant(group.severity)}`}>{displaySeverity(group.severity)}</span><div className="ds-evidence-body"><strong>{group.summary}</strong><p>{group.occurrences} occurrence{group.occurrences === 1 ? "" : "s"} · {group.locations.length} location{group.locations.length === 1 ? "" : "s"} · {actionabilityLabel(group.actionability)}</p><code>{group.rule} · {group.evidenceClasses.join(", ")} evidence</code></div><ChevronRight className="ds-evidence-chevron" /></summary><div className="ds-evidence-locations"><p>{group.occurrences} observation{group.occurrences === 1 ? "" : "s"}. Every recorded location is listed below.</p>{group.locations.length ? group.locations.map((location) => <code tabIndex={-1} key={location}>{location}</code>) : <small>No file location was recorded.</small>}</div></details>;
}

function Empty({ text }: { text: string }) { return <div className="dossierEmpty"><CircleCheck/><p>{text}</p></div>; }
function displaySeverity(value: string) { return value === "INFO" ? "INFORMATIONAL" : value; }
function pillVariant(severity: string) { const rank = severityRank(severity); return rank >= 4 ? "block" : rank === 3 ? "review" : rank === 2 ? "info" : "allow"; }
function severityRank(value: string) { return ({ CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 } as Record<string, number>)[value] || 0; }
function actionabilityLabel(value: string) { return value === "block" ? "block evidence" : value === "investigate" ? "investigation evidence" : value === "review" ? "review evidence" : value === "low" ? "low hardening note" : "contextual observation"; }
