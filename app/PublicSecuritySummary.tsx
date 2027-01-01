import Link from "next/link";
import ReleaseIdentity from "./extensions/ReleaseIdentity";
import MarketplaceRemovalNotice from "./extensions/MarketplaceRemovalNotice";
import ReleaseTimeline from "./extensions/ReleaseTimeline";
import ui from "./extensions/release.module.css";
import { reportSummary } from "./registry/reportSummary";
import PublicAnalysisCallout from "@/app/PublicAnalysisCallout";
import { reportVerdict } from "@/lib/reportVerdict";
import type { CatalogExtension } from "@/lib/productData";
import PermissionPassport from "@/app/extensions/PermissionPassport";
import { buildPermissionPassport } from "@/lib/permissionPassport";
import { assessmentPresentation, type PublicReportNotice } from "@/lib/publicAssessment";

type Props = {
  extension: CatalogExtension;
  version: string;
  versions: Array<Record<string, unknown>>;
  scan: Record<string, unknown> | null;
  fullAnalysisHref?: string;
  signedIn: boolean;
};

export default function PublicSecuritySummary({
  extension,
  version,
  versions,
  scan,
  fullAnalysisHref,
  signedIn,
}: Props) {
  const verdict = reportVerdict(scan ?? {}, extension.id, version, extension.registry);
  const assessment = assessmentPresentation({ assessment_current: scan?.assessment_current as boolean | undefined,
    report_notice_availability: scan?.report_notice_availability as string | undefined,
    report_notice: scan?.report_notice as PublicReportNotice | null | undefined });
  const decision = assessment.label ? "incomplete" : verdict.decision;
  const scanned = Boolean(scan?.id);
  const headline = scanned ? scan?.report_notice_availability === "unavailable" ? "Incomplete" : assessment.label || decision[0].toUpperCase() + decision.slice(1) : "Not analyzed yet";
  const reason = scanned && assessment.label ? assessment.reason : scanned
    ? reportSummary(verdict.reason)
    : "The scan for this version hasn’t finished or hasn’t been requested.";
  const checked = String(scan?.scanned_at || scan?.created_at || "");
  return (
    <main className={ui.page}>
      <Link className={ui.back} href={`/extensions/${encodeURIComponent(extension.id)}`}>
        ← Extension profile
      </Link>
      <header className={ui.cover}>
        <div>
          <ReleaseIdentity
            label="Extension Security Summary"
            extension={extension}
            id={extension.id}
            version={version}
          />
          <MarketplaceRemovalNotice id={extension.id} registry={extension.registry} />
          {scanned && Number.isFinite(Date.parse(checked)) ? (
            <p className={ui.context}>
              Checked{" "}
              <time dateTime={checked}>
                {new Date(checked).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })}
              </time>
            </p>
          ) : null}
        </div>
        <section className={ui.decision} data-state={decision} aria-label="Security outcome">
          <span className={ui.eyebrow}>Scan result</span>
          <strong>{headline}</strong>
          {scanned && (!assessment.label || scan?.report_notice_availability === "unavailable") && <p className={ui.context}>Coverage · {verdict.coverageText} · Required analyzers · {verdict.analyzerStatus}</p>}
          <p>{reason}</p>
          <PublicAnalysisCallout
            extensionId={extension.id}
            version={version}
            scanned={scanned}
            fullAnalysisHref={fullAnalysisHref}
            initialSignedIn={signedIn}
            scanSupported={extension.scan_supported}
            scanSupportReason={extension.scan_support_reason}
          />
        </section>
      </header>
      <div className="gr:grid gr:gap-8 gr:mt-10">
        <PermissionPassport
          compact
          passport={buildPermissionPassport({
            extensionId: extension.id,
            version,
            latestVersion: String(
              versions.find((item) => item.is_latest)?.version || versions[0]?.version || version,
            ),
            scan,
          })}
          reportHref={fullAnalysisHref}
        />
        <ReleaseTimeline extensionId={extension.id} releases={versions} />
      </div>
    </main>
  );
}
