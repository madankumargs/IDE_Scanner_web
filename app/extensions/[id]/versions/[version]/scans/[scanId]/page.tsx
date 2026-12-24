import type { ReportNotice } from "@/lib/admin/reportNotices";
import ReportNoticeBanner from "@/app/ReportNoticeBanner";
import { cache } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { requestScanEvidence } from "@/lib/requestScanEvidence";
import { notFound, redirect } from "next/navigation";
import AnalysisReport from "@/app/ExtensionDossier";
import { getExtensionProduct, getPublicVersionSummary } from "@/lib/productData";
import { cloudflarePrivateAvailable } from "@/lib/cloudflareDeepScan";
import { runtimeSupabase } from "@/lib/supabaseRuntime";
import { parseExtensionDossierData } from "@/lib/reportContract";

export const dynamic = "force-dynamic";

// Full product lookup runs only after the exact report ACL succeeds.
const releaseIdentity = cache((id: string) => getExtensionProduct(id, cloudflarePrivateAvailable() ? runtimeSupabase() || undefined : undefined));

export async function generateMetadata({ params }: { params: Promise<{ id: string; version: string; scanId: string }> }): Promise<Metadata> {
  const route = await params;
  const product = await getPublicVersionSummary(decodeURIComponent(route.id), decodeURIComponent(route.version));
  if (!product) return { title: "Analysis report unavailable", robots: { index: false } };
  const name = product.extension.display_name || product.extension.id;
  const version = decodeURIComponent(route.version);
  return {
    title: `${name} ${version} analysis report`,
    description: `Security analysis report for ${name} ${version}, including exact-release evidence and observed capabilities.`,
    alternates: { canonical: `/extensions/${product.extension.id}/versions/${version}/scans/${route.scanId}` },
    robots: { index: false },
  };
}

export default async function ImmutableScanPage({
  params,
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  params: Promise<{ id: string; version: string; scanId: string }>;
}) {
  const route = await params;
  const id = decodeURIComponent(route.id);
  const version = decodeURIComponent(route.version);
  const scanId = decodeURIComponent(route.scanId);
  const read = await requestScanEvidence(new Request("https://abscissa.dev", { headers: await headers() }));
  const versionProduct = await read(id, version, scanId);
  if (!versionProduct?.scan && !read.signedIn) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(await searchParams)) {
      if (value !== undefined) for (const item of [value].flat()) query.append(key, item);
    }
    const path = "/extensions/" + encodeURIComponent(id) + "/versions/" + encodeURIComponent(version) + "/scans/" + encodeURIComponent(scanId);
    redirect("/account?next=" + encodeURIComponent(path + (query.size ? "?" + query : "")));
  }
  if (!versionProduct?.scan) notFound();
  const extensionProduct = await releaseIdentity(id);
  if (!extensionProduct) notFound();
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
  return <><ReportNoticeBanner scanId={scanId} initial={((versionProduct.scan as Record<string,unknown>).report_notice||null) as ReportNotice|null}/><AnalysisReport data={data} signedIn={read.signedIn} /></>;
}
