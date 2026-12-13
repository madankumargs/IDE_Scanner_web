import type { ReportVerdict } from "@/lib/reportVerdict";

export default function DecisionTree({ verdict, groups }: { verdict: ReportVerdict; groups: number }) {
  return <dl aria-label="Decision tree">
    <div><dt>Artifact</dt><dd>{verdict.artifact ? "Release and SHA-256 recorded" : "Identity unconfirmed"}</dd></div>
    <div><dt>Completion</dt><dd>{verdict.completed ? "Completed" : "Incomplete or failed"}</dd></div>
    <div><dt>Coverage</dt><dd>{verdict.coverageText}</dd></div>
    <div><dt>Evidence</dt><dd>{groups} actionable group{groups === 1 ? "" : "s"}</dd></div>
    <div><dt>Decision</dt><dd>{verdict.decision}</dd></div>
  </dl>;
}
