import { unstable_cache } from "next/cache";
import { cache } from "react";
import { isConcreteVersion } from "@/lib/marketplaceVersion";
import { getExtensionProduct, getPublicInventory, getVersionProduct } from "@/lib/productData";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";
import { getPublicRegistryProduct } from "@/lib/publicRegistrySnapshot";
import { scannedMarketplace } from "@/lib/reportContract";

// Preserve the reviewed profile cohort and advertise at most one release per profile.
export const extensionProfileIds = [
  "amazonwebservices.aws-toolkit-vscode",
  "atlassian.atlascode",
  "Blackboxapp.blackbox",
  "GitHub.codespaces",
  "GitLab.gitlab-workflow",
  "llvm-vs-code-extensions.vscode-clangd",
  "mongodb.mongodb-vscode",
  "ms-playwright.playwright",
] as const;

export function publicReleasePath(id: string, version: string) {
  return `/extensions/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`;
}

export function isIndexablePublicRelease(scan: Record<string, unknown> | null | undefined) {
  return scan?.analysis_status === "complete"
    && /^[a-f0-9]{64}$/i.test(String(scan.artifact_sha256 || ""))
    && scan.assessment_current !== false;
}

export const loadPublicRelease = cache(async (id: string, version: string) => {
  const [extensionProduct, versionProduct] = await Promise.all([
    getExtensionProduct(id),
    getVersionProduct(id, version, undefined, true),
  ]);
  if (!extensionProduct || (!versionProduct && !extensionProduct.versions.some((item) => item.version === version))) return null;
  const result = versionProduct?.scan as Record<string, unknown> | null | undefined;
  const registry = result ? scannedMarketplace(result) : undefined;
  return { extensionProduct, scan: !registry || registry === extensionProduct.extension.registry ? result : null };
});

export const getDiscoverablePublicReleases = unstable_cache(async () => {
  const inventory = await getPublicInventory();
  if (inventory.availability === "unavailable" || !hasAccuracyGateAttestation(inventory.publication)) return [];

  const results = await Promise.all(extensionProfileIds.map(async (id) => {
    const item = inventory.items
      .filter((row) => row.extension_id.toLowerCase() === id.toLowerCase()
        && isConcreteVersion(row.version) && row.public_outcome !== "incomplete")
      .sort((left, right) => right.scanned_at.localeCompare(left.scanned_at))[0];
    if (!item) return null;

    // Use the published profile for discovery. The interactive release page
    // also fetches live Marketplace version history, which a crawl doesn't need.
    const product = await getPublicRegistryProduct(id, "summary").catch(() => null);
    const extension = product?.extension;
    if (!extension || extension.id.toLowerCase() !== id.toLowerCase() || extension.registry === "openvsx"
      || !product?.versions.some(({ version }) => version === item.version)) return null;

    const versionProduct = await getVersionProduct(id, item.version, undefined, true).catch(() => null);
    const scan = versionProduct?.scan as Record<string, unknown> | null | undefined;
    const registry = scan && scannedMarketplace(scan);
    if ((registry && registry !== extension.registry) || !isIndexablePublicRelease(scan) || scan?.id !== item.scan_id
      || scan.artifact_sha256 !== item.artifact_sha256) return null;

    const scanTime = Date.parse(item.scanned_at);
    return {
      name: extension.display_name || extension.id,
      version: item.version,
      path: publicReleasePath(extension.id, item.version),
      lastModified: Number.isFinite(scanTime) && scanTime <= Date.now() ? new Date(scanTime).toISOString() : undefined,
    };
  }));
  return results.filter((release) => release !== null);
}, ["discoverable-public-releases-v1"], { revalidate: 300, tags: ["public-intel", "registry-catalog"] });
