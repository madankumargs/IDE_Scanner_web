import type { Metadata } from "next";
import { cache } from "react";
import type { ReportNotice } from "@/lib/admin/reportNotices";
import ReportNoticeBanner from "@/app/ReportNoticeBanner";
import { notFound } from "next/navigation";
import PublicSecuritySummary from "@/app/PublicSecuritySummary";
import { scannedMarketplace } from "@/lib/reportContract";
import { getExtensionProduct, getVersionProduct } from "@/lib/productData";

// This is a public, exact-release summary. Keep it on ISR so a burst of
// visitors does not make every request repeat the D1 and registry work.
export const revalidate = 300;

type Props = { params: Promise<{ id: string; version: string }> };

const loadRelease = cache(async (id: string, version: string) => {
  const [extensionProduct, versionProduct] = await Promise.all([
    getExtensionProduct(id),
    getVersionProduct(id, version, undefined, true),
  ]);
  if (!extensionProduct || (!versionProduct && !extensionProduct.versions.some((item) => item.version === version))) return null;
  const result = versionProduct?.scan as Record<string, unknown> | null | undefined;
  const registry = result ? scannedMarketplace(result) : undefined;
  const scan = !registry || registry === extensionProduct.extension.registry ? result : null;
  return { extensionProduct, scan };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, version } = await params;
  const release = await loadRelease(id, version);
  if (!release) return { title: "Extension release unavailable", robots: { index: false } };
  const { extensionProduct: { extension }, scan } = release;
  const name = extension.display_name || extension.id;
  const canonical = `/extensions/${encodeURIComponent(extension.id)}/versions/${encodeURIComponent(version)}`;
  const indexable = scan?.analysis_status === "complete"
    && /^[a-f0-9]{64}$/i.test(String(scan.artifact_sha256 || ""))
    && scan.assessment_current !== false;
  const title = `${name} ${version} security review`;
  const description = indexable
    ? `Review permissions, observed capabilities, and the exact package evidence for ${name} ${version} before installing it.`
    : `Check the release details and analysis status for ${name} ${version} on GuardRails.`;
  return {
    title,
    description,
    alternates: { canonical },
    robots: { index: indexable, follow: true },
    openGraph: { title, description, url: canonical, images: ["/opengraph-image"] },
  };
}

export default async function VersionPage({ params }: Props) {
  const { id, version } = await params;
  const release = await loadRelease(id, version);
  if (!release) notFound();
  const { extensionProduct, scan } = release;
  const scanId = scan?.id ? String(scan.id) : "";
  const fullAnalysisHref = scanId ? `/extensions/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/scans/${encodeURIComponent(scanId)}` : undefined;
  const versions = scan
    ? extensionProduct.versions.map((item) => String(item.version || "") === version
      ? { ...item, latest_scan_id: scan.id, scan_state: scan.analysis_status, decision: scan.decision, coverage_percent: scan.coverage_percent, scanned_at: scan.scanned_at || scan.created_at }
      : item)
    : extensionProduct.versions;
  // Authentication is intentionally resolved by the full-analysis route. A
  // public summary must remain cacheable and must not vary its HTML by a
  // session cookie.
  return <>{scanId ? <ReportNoticeBanner scanId={scanId} initial={(scan?.report_notice||null) as ReportNotice|null}/> : null}<PublicSecuritySummary extension={extensionProduct.extension} version={version} versions={versions} scan={scan || null} fullAnalysisHref={fullAnalysisHref} signedIn={false}/></>;
}
