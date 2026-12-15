import { reportAction } from "./reportAction";
import ReleaseIdentity from "@/app/extensions/ReleaseIdentity";
import ui from "@/app/extensions/release.module.css";
import { reportSummary } from "@/app/registry/reportSummary";
import ReportActions from "@/app/ReportActions";
import Link from "next/link";
import { ArrowDown } from "lucide-react";
import { displayedDecision } from "@/lib/classificationContract";
import { decisionExplanation, decisionLabel } from "@/lib/dossierPresentation";
import type { ExtensionDossierData } from "@/lib/reportContract";

type Props = Pick<ExtensionDossierData, "id" | "version" | "extension" | "scan"> & {
  actionableCount: number;
  capabilityCount: number;
};

export default function DossierHeader({
  id,
  version,
  extension,
  scan,
  actionableCount,
  capabilityCount,
}: Props) {
  const decision = displayedDecision(scan);
  const action = reportAction({ decision, actionableCount, capabilityCount });
  return (
    <header className={ui.cover}>
      <div className="gr:min-w-0">
        <ReleaseIdentity extension={extension} id={id} version={version} label="Extension release report" />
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
        <div className={ui.eyebrow}>Scan result · {decisionLabel(decision)}</div>
        <strong>
          {decision === "allow" && !actionableCount
            ? "No findings require review"
            : decision === "block"
              ? "This version was flagged"
              : decision === "review" || actionableCount
                ? "Review before installing"
                : decisionLabel(decision)}
        </strong>
        <p>{reportSummary(String(scan.decision_reason || decisionExplanation(decision)))}</p>
        <a className={ui.primary} href={action.href}>
          {action.label} <ArrowDown size={15} aria-hidden="true" />
        </a>
      </section>
    </header>
  );
}
