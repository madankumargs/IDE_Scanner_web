import type { Metadata } from "next";
import { BadgeCheck } from "lucide-react";
import { unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import ExtensionIcon from "@/app/ExtensionIcon";
import ProfileReadme from "@/app/ProfileReadme";
import { isConcreteVersion, openVsxProfile } from "@/lib/marketplace";
import { getPublicVersionSummary } from "@/lib/productData";
import Link from "next/link";
import { readMarketplaceText } from "@/lib/marketplaceText";

const loadProfile = unstable_cache((id: string) => openVsxProfile(id, 6500),
  ["open-vsx-profiles-v2"], { revalidate: 900, tags: ["registry-versions"] });

type Route = { params: Promise<{ id: string }>; searchParams: Promise<{ version?: string | string[] }> };

export async function generateMetadata({ params }: Route): Promise<Metadata> {
  const { id } = await params;
  return {
    title: `${id} on Open VSX`,
    description: `Browse Open VSX releases and publisher documentation for ${id}.`,
    alternates: { canonical: `/extensions/open-vsx/${encodeURIComponent(id)}` },
  };
}

export default async function OpenVsxProfile({ params, searchParams }: Route) {
  const { id } = await params;
  const { version: requested } = await searchParams;
  if (!/^[\w-]{1,128}\.[\w.-]{1,128}$/.test(id)) notFound();
  const [namespace, ...nameParts] = id.split(".");
  const publisherUrl = `https://open-vsx.org/extension/${encodeURIComponent(namespace)}/${encodeURIComponent(nameParts.join("."))}`;
  let profile: Awaited<ReturnType<typeof loadProfile>>;
  try {
    profile = await loadProfile(id);
  } catch {
    return <main className="extensionProfile productExtensionProfile"><section className="profileSection">
      <header><h1>{id} on Open VSX</h1></header>
      <p>Open VSX couldn’t load this listing. Try again or open the listing on the marketplace.</p>
      <a href={publisherUrl}>View on Open VSX</a>
    </section></main>;
  }
  if (!profile) notFound();
  const { extension } = profile;
  const versions = profile.versions.slice(0, 120);
  const version = typeof requested === "string" ? requested : extension.version;
  if (!isConcreteVersion(version) || (version !== extension.version && !versions.some((release) => release.version === version))) notFound();
  const base = `/extensions/open-vsx/${encodeURIComponent(extension.extension_id)}`;
  const product = await getPublicVersionSummary(extension.extension_id, version);
  const scan = product?.scan as Record<string, unknown> | null | undefined;
  const reportHref = scan?.id && await matchesOpenVsxArtifact(extension.extension_id, version, scan.artifact_sha256)
    ? `/extensions/${encodeURIComponent(extension.extension_id)}/versions/${encodeURIComponent(version)}/scans/${encodeURIComponent(String(scan.id))}`
    : null;

  return <main className="extensionProfile productExtensionProfile">
    <header className="profileHeader productProfileHeader">
      <div className="profileIdentity">
        <ExtensionIcon publisher={extension.publisher} iconUrl={extension.icon_url} name={extension.display_name} size="lg" />
        <div><span>Open VSX</span><h1>{extension.display_name}</h1><code>{extension.extension_id}</code><p>{extension.short_description}</p></div>
      </div>
      <div className="profileActions"><a className="button buttonQuiet" href={publisherUrl}>View on Open VSX</a></div>
    </header>
    <div className="profileFacts">
      <span>Publisher <strong>{extension.publisher}{extension.publisher_verified ? <BadgeCheck size={15} aria-label="Verified by Open VSX"/> : null}</strong></span>
      <span>Downloads <strong>{extension.install_count.toLocaleString("en")}</strong></span>
      <span>Latest version <strong>{extension.version}</strong></span>
    </div>
    <section className="profileSection">
      <header><h2>Open VSX {version}</h2></header>
      {reportHref ? <><p>The Open VSX package checksum matches the SHA-256 in this published report.</p><Link className="button buttonDark" href={reportHref}>Read analysis report</Link></> : <p>No public report is verified for this Open VSX package.</p>}
    </section>
    <ProfileReadme extensionId={extension.extension_id} version={version} registry="openvsx" documentationUrl={publisherUrl}/>
    <section className="profileSection" aria-label="Open VSX release history">
      <header><h2>Release history</h2></header>
      <ul>{versions.map((release) => <li key={release.version}>
        <Link href={`${base}?version=${encodeURIComponent(release.version)}`} aria-current={release.version === version ? "page" : undefined}>{release.version}</Link>
        {release.is_latest ? " · Latest" : ""}
      </li>)}</ul>
    </section>
  </main>;
}

const openVsxChecksum = unstable_cache(async (id: string, version: string) => {
  const [publisher, ...nameParts] = id.split(".");
  const namespace = encodeURIComponent(publisher);
  const name = encodeURIComponent(nameParts.join("."));
  const release = encodeURIComponent(version);
  const endpoint = new URL(`https://open-vsx.org/api/${namespace}/${name}/${release}/file/${namespace}.${name}-${release}.sha256`);
  const checksum = (await readMarketplaceText(endpoint, 128))?.trim().toLowerCase() || "";
  return /^[a-f0-9]{64}$/.test(checksum) ? checksum : null;
}, ["open-vsx-package-checksum-v1"], { revalidate: 900 });

async function matchesOpenVsxArtifact(id: string, version: string, hash: unknown) {
  const normalized = String(hash || "").toLowerCase();
  return /^[a-f0-9]{64}$/.test(normalized) && (await openVsxChecksum(id, version).catch(() => null)) === normalized;
}
