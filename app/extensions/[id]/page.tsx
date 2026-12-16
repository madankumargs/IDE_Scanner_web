import ReleaseIdentity from "../ReleaseIdentity";
import ui from "../release.module.css";
import { reportSummary } from "@/app/registry/reportSummary";
import type { ReportNotice } from "@/lib/admin/reportNotices";
import ReportNoticeBanner from "@/app/ReportNoticeBanner";
import type { Metadata } from "next";
import Link from "next/link";
import { formatRating } from "../formatRating";
import { notFound } from "next/navigation";
import { BadgeCheck, Download, GitCompareArrows } from "lucide-react";
import { getExtensionProduct, getPublicInventory, getVersionProduct } from "@/lib/productData";
import { rankRelatedExtensions } from "@/lib/relatedExtensions";
import alternativesStyles from "@/app/extensions/alternatives.module.css";
import DeepScanButton from "@/app/DeepScanButton";
import WatchExtension from "@/app/WatchExtension";
import ExtensionIcon from "@/app/ExtensionIcon";
import ProfileReadme from "@/app/ProfileReadme";
import ReleaseTimeline from "@/app/extensions/ReleaseTimeline";
import PermissionPassport from "@/app/extensions/PermissionPassport";
import PermissionDiffCard from "@/app/extensions/PermissionDiffCard";
import { buildPermissionPassport } from "@/lib/permissionPassport";
import { scannedMarketplace, type ReportFile } from "@/lib/reportContract";
import { extensionPageModel, scanDecision } from "@/lib/extensionPageModel";

// Public extension profiles are safe to serve from ISR. User-specific scan
// actions and reports remain behind their own authenticated API/page routes.
export const revalidate = 300;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const product = await getExtensionProduct(decodeURIComponent(id));
  if (!product) return { title: "Extension not found" };
  const name = product.extension.display_name || product.extension.id;
  const publisher = product.extension.publisher;
  return {
    title: `${name} by ${publisher} – VS Code extension permissions`,
    description: `See what the ${name} VS Code extension can access and which versions GuardRails has checked. Compare releases and review permissions before installing.`,
    alternates: { canonical: `/extensions/${product.extension.id}` },
  };
}

export default async function ExtensionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await getExtensionProduct(decodeURIComponent(id));
  if (!product) notFound();
  const latest = product.versions.find((item) => item.is_latest) || product.versions[0];
  const version = String(latest?.version || product.extension.latest_version || "unknown");
  const versionProduct =
    version === "unknown" ? null : await getVersionProduct(product.extension.id, version, undefined, true);
  const currentScan = (versionProduct?.scan as Record<string, unknown> | null | undefined) || product.scan;
  const registry = currentScan ? scannedMarketplace(currentScan) : undefined;
  const scan = !registry || registry === product.extension.registry ? currentScan : null;
  const files = (scan ? versionProduct?.files || [] : []) as ReportFile[];
  const pageModel = extensionPageModel(product.extension.id, version, scan);
  const decision = pageModel.decision;
  const reportHref = pageModel.reportHref;
  const inventory = await getPublicInventory().catch(() => null);
  const alternatives = inventory
    ? rankRelatedExtensions(
        {
          extension_id: product.extension.id,
          display_name: product.extension.display_name,
          description: product.extension.description,
          publisher: product.extension.publisher,
          decision,
          severity: scan ? String(scan.severity || "") : undefined,
        },
        inventory.items,
      )
    : [];
  const publisherReadmeHref =
    product.extension.registry === "openvsx"
      ? `https://open-vsx.org/extension/${encodeURIComponent(product.extension.publisher)}/${encodeURIComponent(product.extension.name)}`
      : `https://marketplace.visualstudio.com/items?itemName=${encodeURIComponent(product.extension.id)}`;
  return (
    <main className={ui.page} data-extension-profile>
      {scan?.id ? (
        <ReportNoticeBanner
          scanId={String(scan.id)}
          initial={(scan.report_notice || null) as ReportNotice | null}
        />
      ) : null}
      <Link href="/registry" className={ui.back}>
        ← Extension registry
      </Link>
      <header className={ui.cover}>
        <div className="gr:min-w-0">
          <ReleaseIdentity
            extension={product.extension}
            id={product.extension.id}
            version={version}
            label="Extension profile"
          />
          <div className={ui.facts}>
            <span>
              <strong>{formatCount(product.extension.installs)}</strong> installs
            </span>
            {formatRating(product.extension.rating) ? (
              <span>
                <strong>{formatRating(product.extension.rating)}</strong> rating
              </span>
            ) : null}
            {product.extension.repository_url ? (
              <a className="gr:text-accent" href={product.extension.repository_url}>
                Repository ↗
              </a>
            ) : null}
          </div>
          <div className={ui.tools}>
            <a href={`vscode:extension/${product.extension.id}`}>
              Open in VS Code <Download size={16} />
            </a>
            <Link
              href={`/compare?extension=${encodeURIComponent(product.extension.id)}&to=${encodeURIComponent(version)}`}
            >
              <GitCompareArrows size={15} />
              Compare releases
            </Link>
            <WatchExtension extensionId={product.extension.id} />
          </div>
        </div>
        <section id="overview" className={ui.decision} data-state={decision}>
          <span className={ui.eyebrow}>Current release</span>
          <h2>
            {scan
              ? decisionHeadline(decision)
              : product.extension.scan_supported === false
                ? "This package cannot be scanned here."
                : "This version has not been scanned yet."}
          </h2>
          <p>
            {scan
              ? reportSummary(String(scan.decision_reason || "")) ||
                "Open the report to see what the scan covered."
              : product.extension.scan_supported === false
                ? product.extension.scan_support_reason || "This package is incompatible with VS Code."
                : "Check the publisher and release history before installing."}
          </p>
          {scan ? (
            <Link className={ui.primary} href={reportHref}>
              Read Analysis Report
            </Link>
          ) : (
            <DeepScanButton
              extensionId={product.extension.id}
              version={version}
              scanSupported={product.extension.scan_supported}
              scanSupportReason={product.extension.scan_support_reason}
            />
          )}
        </section>
      </header>
      <div className="gr:mt-10 gr:grid gr:gap-7 gr:min-w-0">
        <PermissionPassport
          passport={buildPermissionPassport({
            extensionId: product.extension.id,
            version,
            latestVersion: version,
            scan,
          })}
        />
        <PermissionDiffCard
          extensionId={product.extension.id}
          currentVersion={version}
          versions={product.versions}
        />
        <ReleaseTimeline extensionId={product.extension.id} releases={product.versions} />
        <details className={ui.disclosure} id="documentation">
          <summary>Publisher documentation</summary>
          <div className={ui.paper}>
            <ProfileReadme
              extensionId={product.extension.id}
              version={version}
              registry={product.extension.registry === "openvsx" ? "openvsx" : "vs-marketplace"}
              scanId={String(scan?.id || "")}
              files={files}
              documentationUrl={publisherReadmeHref}
            />
          </div>
        </details>
        {alternatives.length ? (
          <section id="alternatives" className={`profileSection ${alternativesStyles.alternatives}`}>
            <header>
              <span>Related extensions</span>
              <h2>Compare alternatives</h2>
            </header>
            <p className={alternativesStyles.explainer}>
              Review the published version and permissions of each alternative.
            </p>
            <div className={alternativesStyles.grid}>
              {alternatives.map((item) => {
                const itemDecision = decisionState(item.decision);
                return (
                  <Link
                    className={alternativesStyles.card}
                    href={`/extensions/${encodeURIComponent(item.extension_id)}`}
                    key={item.extension_id}
                  >
                    <ExtensionIcon
                      iconUrl={item.icon_url}
                      publisher={item.publisher}
                      name={item.display_name}
                    />
                    <span className={alternativesStyles.cardBody}>
                      <strong>{item.display_name}</strong>
                      <span className={alternativesStyles.publisher}>
                        {item.publisher}
                        {item.publisher_verified ? <BadgeCheck size={13} /> : null}
                      </span>
                      <span className={`scanState decisionState ${itemDecision}`}>
                        {decisionLabel(itemDecision)}
                      </span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}

function decisionState(value: unknown) {
  return scanDecision(value);
}
function decisionLabel(value: ReturnType<typeof decisionState>): string {
  return value === "allow"
    ? "ANALYZED"
    : value === "review"
      ? "ATTENTION"
      : value === "block"
        ? "FLAGGED BY POLICY"
        : value === "incomplete"
          ? "ANALYSIS PENDING"
          : "NOT SCANNED";
}
function decisionHeadline(value: ReturnType<typeof decisionState>): string {
  return value === "allow"
    ? "Analysis complete"
    : value === "review"
      ? "Review before installing"
      : value === "block"
        ? "Flagged by policy"
        : value === "incomplete"
          ? "The scan needs to finish."
          : "This version has not been scanned yet.";
}
function formatCount(value: number): string {
  return new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}
