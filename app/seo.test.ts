import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sitemap from "./sitemap";
import { seoGuides } from "@/lib/seoGuides";
import type { PublicRegistrySnapshot } from "@/lib/publicRegistrySnapshot";
import { metadata as workspaceMetadata } from "./workspace/layout";
import { generateMetadata } from "./guides/[slug]/page";
import { generateMetadata as generateReleaseMetadata } from "./extensions/[id]/versions/[version]/page";

const registryReads = vi.hoisted(() => ({
  getPublicDiscoveryCandidates: vi.fn(),
  getExtensionProduct: vi.fn(),
  getVersionProduct: vi.fn(),
  getPublicVersionSummary: vi.fn(),
  getPublicRegistryProduct: vi.fn(),
}));
vi.mock("@/lib/productData", () => registryReads);
vi.mock("@/lib/publicRegistrySnapshot", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/publicRegistrySnapshot")>(),
  getPublicRegistryProduct: registryReads.getPublicRegistryProduct,
}));
vi.mock("next/cache", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/cache")>(),
  unstable_cache: (read: unknown) => read,
}));

const digest = "a".repeat(64);
const reportDate = "2026-09-30T10:00:00.000Z";

beforeEach(() => {
  vi.resetAllMocks();
  registryReads.getPublicDiscoveryCandidates.mockResolvedValue({ availability: "unavailable" });
});

describe("search discovery", () => {
  it("keeps static discovery available when the registry is unavailable", async () => {
    const entries = await sitemap();
    const urls = entries.map(entry => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).not.toContain("https://abscissa.dev/workspace");
    expect(workspaceMetadata.robots).toMatchObject({ index: false });
    for (const { slug } of seoGuides) expect(urls.filter(url => url === `https://abscissa.dev/guides/${slug}`)).toHaveLength(1);
    expect(entries.every(entry => entry.lastModified === undefined)).toBe(true);
  });
  it("lists a bounded cohort of canonical profiles backed by completed public evidence", async () => {
    const registry = JSON.parse(readFileSync(
      new URL("../public/registry-snapshot.json", import.meta.url),
      "utf8",
    )) as PublicRegistrySnapshot;
    expect(registry.inventory.publication?.accuracy_gate_corpus_id).toBeTruthy();
    expect(registry.inventory.publication?.accuracy_gate_corpus_version).toBeTruthy();
    expect(registry.inventory.publication?.accuracy_gate_sha256).toMatch(/^[a-f0-9]{64}$/);
    const profiles = (await sitemap()).map(({ url }) => url).filter(url => url.startsWith("https://abscissa.dev/extensions/"));
    expect(profiles.length).toBeGreaterThan(0);
    expect(profiles.length).toBeLessThanOrEqual(12);
    expect(new Set(profiles.map(url => url.toLowerCase())).size).toBe(profiles.length);

    for (const url of profiles) {
      // Only profile routes, not version/scan URLs, private IDs or query variants.
      expect(url).toMatch(/^https:\/\/abscissa\.dev\/extensions\/[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/i);
      const id = url.slice(url.lastIndexOf("/") + 1);
      const product = registry.products[id.toLowerCase()];
      expect(product?.extension.id).toBe(id);
      expect(product?.extension.display_name.trim()).toBeTruthy();
      const hasEvidence = registry.inventory.items.some(item =>
        item.extension_id === id &&
        ["allow", "review", "block"].includes(item.decision) &&
        Boolean(item.version.trim()) &&
        !["latest", "unknown"].includes(item.version.toLowerCase()) &&
        /^[a-f0-9]{64}$/i.test(item.artifact_sha256) &&
        product?.scans.some(({ version, scan }) =>
          version === item.version &&
          scan.id === item.scan_id &&
          scan.analysis_status === "complete" &&
          scan.artifact_sha256 === item.artifact_sha256
        )
      );
      expect(hasEvidence, `${id} must have a matching completed public artifact`).toBe(true);
    }
  });

  it("lists canonical exact releases only when their active public evidence matches the page", async () => {
    const rows = [
      ["GitHub.codespaces", "1.0.0", "published"],
      ["GitHub.codespaces", "latest", "alias"],
      ["atlassian.atlascode", "2.0.0", "corrected"],
      ["ms-playwright.playwright", "3.0.0", "rotated"],
      ["mongodb.mongodb-vscode", "4.0.0", "wrong-registry"],
    ];
    const items = rows.map(([extension_id, version, scan_id]) => ({
      extension_id, version, scan_id, artifact_sha256: digest, scanned_at: reportDate,
    }));
    registryReads.getPublicDiscoveryCandidates.mockResolvedValue({
      items,
      publication: { accuracy_gate_corpus_id: "test", accuracy_gate_corpus_version: "1", accuracy_gate_sha256: digest },
    });
    registryReads.getPublicRegistryProduct.mockImplementation(async (id: string) => ({
      extension: { id, display_name: id, registry: "vs-marketplace" },
      versions: rows.filter(([extensionId]) => extensionId === id).map(([, version]) => ({ version })),
    }));
    registryReads.getVersionProduct.mockImplementation(async (_id: string, version: string) => ({
      scan: {
        id: version === "3.0.0" ? "new-publication" : rows.find((row) => row[1] === version)?.[2],
        analysis_status: "complete",
        artifact_sha256: digest,
        assessment_current: version !== "2.0.0",
        artifact_identity: { registry: version === "4.0.0" ? "openvsx" : "vs-marketplace" },
      },
    }));

    expect((await sitemap()).filter(({ url }) => url.includes("/versions/"))).toEqual([
      { url: "https://abscissa.dev/extensions/GitHub.codespaces/versions/1.0.0", lastModified: reportDate },
    ]);
    expect(registryReads.getVersionProduct).not.toHaveBeenCalledWith("GitHub.codespaces", "latest", undefined, true);
    expect(registryReads.getExtensionProduct).not.toHaveBeenCalled();

    registryReads.getPublicDiscoveryCandidates.mockResolvedValue({ items });
    expect((await sitemap()).some(({ url }) => url.includes("/versions/"))).toBe(false);
  });

  it("gives each generated guide its own canonical and social URL", async () => {
    for (const { slug } of seoGuides) {
      const params = { slug };
      const metadata = await generateMetadata({ params: Promise.resolve(params) });
      expect(metadata.alternates?.canonical).toBe(`/guides/${params.slug}`);
      expect(metadata.openGraph?.url).toBe(`/guides/${params.slug}`);
      expect(metadata.description).toBeTruthy();
    }
    expect((await generateMetadata({ params: Promise.resolve({ slug: "missing" }) })).robots).toMatchObject({ index: false });
  });
});

describe("canonical exact release metadata identity", () => {
  it.each([
    { verified: false },
    { original_registry_artifact: false },
    { signature: { package_integrity: { matched: false } } },
    { signature: { metadata_matches_artifact: false } },
  ])("returns noindex for an explicit artifact contradiction %j", async (identity) => {
    const id = "Publisher.tool", version = "1.0.0";
    registryReads.getPublicVersionSummary.mockResolvedValue({
      extension: { id, display_name: "Tool", registry: "vs-marketplace" },
      scan: { id: "published-scan", artifact_sha256: digest, analysis_status: "complete",
        artifact_identity: { registry: "vs-marketplace", ...identity } },
    });
    const metadata = await generateReleaseMetadata({ params: Promise.resolve({ id, version }) });
    expect(metadata.alternates?.canonical).toBe("/extensions/Publisher.tool/versions/1.0.0");
    expect(metadata.robots).toMatchObject({ index: false });
  });
  it("does not noindex solely because detached signature verification is unsupported", async () => {
    const id = "Publisher.tool", version = "2.0.0";
    registryReads.getPublicVersionSummary.mockResolvedValue({
      extension: { id, display_name: "Tool", registry: "vs-marketplace" },
      scan: { id: "published-scan", artifact_sha256: digest, analysis_status: "complete",
        artifact_identity: { registry: "vs-marketplace", signature: { verified: false, verification_supported: false } } },
    });
    const metadata = await generateReleaseMetadata({ params: Promise.resolve({ id, version }) });
    expect(metadata.robots).toMatchObject({ index: true });
  });
});
