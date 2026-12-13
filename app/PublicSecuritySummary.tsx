import { reportVerdict } from "@/lib/reportVerdict";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import ExtensionIdentity from "@/app/ExtensionIdentity";
import PublicAnalysisCallout from "@/app/PublicAnalysisCallout";
import { decisionLabel } from "@/lib/dossierPresentation";
import { scanDecision } from "@/lib/extensionPageModel";
import type { CatalogExtension } from "@/lib/productData";
import PermissionPassport from "@/app/extensions/PermissionPassport";
import { buildPermissionPassport } from "@/lib/permissionPassport";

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
  const scanned = Boolean(scan);
  const verdict = reportVerdict(scan ?? {}, extension.id, version, extension.registry);
  const { decision, reason, coverageText } = verdict;
  const headline = scanned ? decision[0].toUpperCase() + decision.slice(1) : "Not analyzed yet";
  return (
    <main className="securitySummary">
      <Link
        className="dossierBack"
        href={`/extensions/${encodeURIComponent(extension.id)}`}
      >
        Back to extension profile
      </Link>
      <header className="summaryMast">
        <ExtensionIdentity
          size="lg"
          eyebrow="Extension Security Summary"
          id={extension.id}
          version={version}
          name={extension.display_name}
          iconUrl={extension.icon_url}
          publisher={extension.publisher}
          verified={extension.publisher_verified}
        />
        <div className={`summaryOutcome ${decision}`}>
          <span>Security outcome</span>
          <strong>{headline}</strong>
          {scanned && <span>Coverage · {coverageText}</span>}
          <p>{scanned ? reason : "No scan is available for this exact version."}</p>
        </div>
      </header>
      <section className="summaryProof">
        <article>
          <span>Checked version</span>
          <strong>{version}</strong>
        </article>
        <article>
          <span>Analysis status</span>
          <strong>{!scanned ? "Not available" : verdict.complete ? "Completed" : "Incomplete"}</strong>
        </article>
        <article>
          <span>{verdict.complete ? "Analyzed" : "Scan date"}</span>
          <strong>
            {scanned && (scan?.created_at || scan?.scanned_at)
              ? new Date(String(scan.created_at || scan.scanned_at)).toLocaleDateString()
              : "—"}
          </strong>
        </article>
      </section>
      <PublicAnalysisCallout
        extensionId={extension.id}
        version={version}
        scanned={scanned}
        fullAnalysisHref={fullAnalysisHref}
        initialSignedIn={signedIn}
        scanSupported={extension.scan_supported}
        scanSupportReason={extension.scan_support_reason}
      />
      <PermissionPassport
        compact
        passport={buildPermissionPassport({
          extensionId: extension.id,
          version,
          latestVersion: String(
            versions.find((item) => item.is_latest)?.version ||
              versions[0]?.version ||
              version,
          ),
          scan,
        })}
        reportHref={fullAnalysisHref}
      />
      <section className="summaryVersions">
        <span className="kicker">Release context</span>
        <h2>Versions</h2>
        {versions.slice(0, 6).map((item) => (
          <Link
            key={String(item.version)}
            href={`/extensions/${encodeURIComponent(extension.id)}/versions/${encodeURIComponent(String(item.version))}`}
          >
            <strong>{String(item.version)}</strong>
            <span>
              {item.version === version ? headline : scanDecision(item.decision) === "not-scanned"
                ? "Not analyzed"
                : decisionLabel(scanDecision(item.decision))}
            </span>
            <ArrowRight size={15} />
          </Link>
        ))}
      </section>
    </main>
  );
}
