import type { Metadata } from "next";
import ui from "../../release.module.css";
import { unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import ReleaseIdentity from "../../ReleaseIdentity";
import ProfileReadme from "@/app/ProfileReadme";
import { isConcreteVersion, openVsxProfile } from "@/lib/marketplace";
import { getPublicVersionSummary } from "@/lib/productData";
import Link from "next/link";
import { readMarketplaceText } from "@/lib/marketplaceText";

const loadProfile = unstable_cache((id: string) => openVsxProfile(id, 6500), ["open-vsx-profiles-v2"], {
  revalidate: 900,
  tags: ["registry-versions"],
});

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
    return (
      <main className={ui.page}>
        <section className="gr:py-14 gr:grid gr:gap-5">
          <header>
            <h1>{id} on Open VSX</h1>
          </header>
          <p>Open VSX couldn’t load this listing. Try again or open the listing on the marketplace.</p>
          <a className="gr:text-accent" href={publisherUrl}>
            View on Open VSX
          </a>
        </section>
      </main>
    );
  }
  if (!profile) notFound();
  const { extension } = profile;
  const versions = profile.versions.slice(0, 120);
  const version = typeof requested === "string" ? requested : extension.version;
  if (
    !isConcreteVersion(version) ||
    (version !== extension.version && !versions.some((release) => release.version === version))
  )
    notFound();
  const base = `/extensions/open-vsx/${encodeURIComponent(extension.extension_id)}`;
  const product = await getPublicVersionSummary(extension.extension_id, version);
  const scan = product?.scan as Record<string, unknown> | null | undefined;
  const reportHref =
    scan?.id && (await matchesOpenVsxArtifact(extension.extension_id, version, scan.artifact_sha256))
      ? `/extensions/${encodeURIComponent(extension.extension_id)}/versions/${encodeURIComponent(version)}/scans/${encodeURIComponent(String(scan.id))}`
      : null;

  return (
    <main className={ui.page}>
      <Link className={ui.back} href="/registry">
        ← Extension registry
      </Link>
      <header className={ui.cover}>
        <div>
          <ReleaseIdentity
            label="Extension profile"
            extension={{ ...extension, registry: "openvsx" }}
            id={extension.extension_id}
            version={version}
          />
          <div className={ui.facts}>
            <span>
              <strong>{extension.install_count.toLocaleString("en")}</strong> downloads
            </span>
            <span>
              Latest version <strong>{extension.version}</strong>
            </span>
          </div>
          <div className={ui.tools}>
            <a href={publisherUrl}>View on Open VSX</a>
          </div>
        </div>
        <section className={ui.decision}>
          <span className={ui.eyebrow}>Open VSX · {version}</span>
          <h2>{reportHref ? "Scan report available" : "No matching report"}</h2>
          {reportHref ? (
            <>
              <p>The report covers this Open VSX package.</p>
              <Link className={ui.primary} href={reportHref}>
                Read analysis report
              </Link>
            </>
          ) : (
            <p>No public report is verified for this Open VSX package.</p>
          )}
        </section>
      </header>
      <details className={ui.disclosure}>
        <summary>Publisher documentation</summary>
        <div className={ui.paper}>
          <ProfileReadme
            extensionId={extension.extension_id}
            version={version}
            registry="openvsx"
            documentationUrl={publisherUrl}
          />
        </div>
      </details>
      <section className="gr:mt-8" aria-label="Open VSX release history">
        <header>
          <h2>Release history</h2>
        </header>
        <ul className="gr:grid gr:gap-4 gr:grid-cols-2 gr:md:grid-cols-4 gr:mt-6 gr:list-none gr:p-0">
          {versions.map((release) => (
            <li key={release.version}>
              <Link
                className="gr:text-accent"
                href={`${base}?version=${encodeURIComponent(release.version)}`}
                aria-current={release.version === version ? "page" : undefined}
              >
                {release.version}
              </Link>
              {release.is_latest ? " · Latest" : ""}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

const openVsxChecksum = unstable_cache(
  async (id: string, version: string) => {
    const [publisher, ...nameParts] = id.split(".");
    const namespace = encodeURIComponent(publisher);
    const name = encodeURIComponent(nameParts.join("."));
    const release = encodeURIComponent(version);
    const endpoint = new URL(
      `https://open-vsx.org/api/${namespace}/${name}/${release}/file/${namespace}.${name}-${release}.sha256`,
    );
    const checksum = (await readMarketplaceText(endpoint, 128))?.trim().toLowerCase() || "";
    return /^[a-f0-9]{64}$/.test(checksum) ? checksum : null;
  },
  ["open-vsx-package-checksum-v1"],
  { revalidate: 900 },
);

async function matchesOpenVsxArtifact(id: string, version: string, hash: unknown) {
  const normalized = String(hash || "").toLowerCase();
  return (
    /^[a-f0-9]{64}$/.test(normalized) && (await openVsxChecksum(id, version).catch(() => null)) === normalized
  );
}
