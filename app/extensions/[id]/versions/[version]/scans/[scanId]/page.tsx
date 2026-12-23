import type { ReportNotice } from "@/lib/admin/reportNotices";
import ReportNoticeBanner from "@/app/ReportNoticeBanner";
import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AnalysisReport from "@/app/ExtensionDossier";
import { getExtensionProduct, getVersionScanProduct } from "@/lib/productData";
import { parseExtensionDossierData } from "@/lib/reportContract";
import { cloudflarePrivateAvailable } from "@/lib/cloudflareDeepScan";
import { cloudflareGuestTrialToken, cloudflareSessionActive, cloudflareSessionUser } from "@/lib/cloudflareSession";
import { serverDb } from "@/lib/supabaseServer";
import { runtimeSupabase } from "@/lib/supabaseRuntime";

export const dynamic = "force-dynamic";

// Use the same per-request identity lookup for metadata and the report.
const releaseIdentity = cache((id:string)=>getExtensionProduct(id, cloudflarePrivateAvailable() ? runtimeSupabase() || undefined : undefined));

export async function generateMetadata({ params }: { params: Promise<{ id: string; version: string; scanId: string }> }): Promise<Metadata> {
  const route = await params;
  const product = await releaseIdentity(decodeURIComponent(route.id));
  if (!product) return { title: "Analysis report unavailable", robots: { index: false } };
  const name = product.extension.display_name || product.extension.id;
  const version = decodeURIComponent(route.version);
  return {
    title: `${name} ${version} analysis report`,
    description: `Security analysis report for ${name} ${version}, including exact-release evidence and observed capabilities.`,
    alternates: { canonical: `/extensions/${product.extension.id}/versions/${version}/scans/${route.scanId}` },
  };
}

export default async function ImmutableScanPage({
  params,
}: {
  params: Promise<{ id: string; version: string; scanId: string }>;
}) {
  const route = await params;
  const id = decodeURIComponent(route.id);
  const version = decodeURIComponent(route.version);
  const scanId = decodeURIComponent(route.scanId);
  const cloudflare = cloudflarePrivateAvailable();
  const cloudflareUser = cloudflare ? await cloudflareSessionUser() : null;
  // Cloudflare injects runtime variables per request. Use the runtime
  // Supabase client as the compatibility path for immutable reports that
  // predate the D1 publication mirror; the report still has to pass the
  // exact version/scan identity checks in getVersionScanProduct.
  const legacyClient = cloudflare ? runtimeSupabase() : null;
  const [claims, extensionProduct, versionProduct] = await Promise.all([
    cloudflare ? (cloudflareUser ? true : cloudflareSessionActive()) : serverDb().then((db) => db.auth.getClaims().then((result) => Boolean(result.data?.claims))).catch(() => false),
    releaseIdentity(id),
    getVersionScanProduct(id, version, scanId, legacyClient || undefined, {
      skipCloudflareCatalog: true,
      authorizedUserId: cloudflareUser?.id,
      guestTrialToken: cloudflare ? await cloudflareGuestTrialToken() : undefined,
    }),
  ]);
  if (!extensionProduct || !versionProduct?.scan) notFound();
  let data = null;
  try {
    data = parseExtensionDossierData({
      id,
      version,
      extension: extensionProduct.extension,
      versions: extensionProduct.versions,
      scan: versionProduct.scan,
      findings: versionProduct.findings || [],
      files: versionProduct.files || [],
      dependencies: versionProduct.dependencies || [],
    });
  } catch {
    data = null;
  }
  if (!data) {
    return (
      <main className="versionProductPage">
        <section className="emptyVersion">
          <span>Report unavailable</span>
          <h1>This immutable report cannot be verified.</h1>
          <p>
            The report is missing required exact-artifact identity or uses an
            unsupported outcome. It has not been presented as a security
            decision.
          </p>
        </section>
      </main>
    );
  }
  return <><ReportNoticeBanner scanId={scanId} initial={((versionProduct.scan as Record<string,unknown>).report_notice||null) as ReportNotice|null}/><AnalysisReport data={data} signedIn={claims} /></>;
}
