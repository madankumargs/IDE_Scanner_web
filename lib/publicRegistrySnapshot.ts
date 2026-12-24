import { cache } from "react";
import { registryAssets, registryIndex, registryProductAsset } from "./registryAssets";
import type { PublicMetrics } from "@/lib/publicMetrics";
import type {
  CatalogExtension,
  PublicInventory,
  PublicInventoryItem,
  PublicSecurityFeedItem,
} from "@/lib/productData";
import {
  getCloudflareRegistryPublication,
  getCloudflareRegistryProductWithProof,
  getCloudflareRegistrySnapshot,
} from "@/lib/cloudflareRegistry";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";

const DEFAULT_SNAPSHOT_URL =
  "https://raw.githubusercontent.com/preethamak/IDE_Scanner_web/main/public/registry-snapshot.json";
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;

export type PublicRegistryProduct = {
  detail_state?: "complete" | "summary_only";
  extension: CatalogExtension;
  versions: Array<Record<string, unknown>>;
  scans: Array<{
    version: string;
    scan: Record<string, unknown>;
    findings: Array<Record<string, unknown>>;
    files: Array<Record<string, unknown>>;
    dependencies: Array<Record<string, unknown>>;
  }>;
};

export type PublicRegistrySnapshot = {
  schema_version: 1;
  generated_at: string;
  metrics: PublicMetrics;
  feed: PublicSecurityFeedItem[];
  inventory: PublicInventory;
  history?: PublicInventoryItem[];
  catalog: CatalogExtension[];
  benchmark: {
    rows: Array<Record<string, unknown>>;
    published: number;
    awaiting: number;
  };
  products: Record<string, PublicRegistryProduct>;
};

let cached: { expiresAt: number; value: PublicRegistrySnapshot | null } | null =
  null;

/**
 * Read-only emergency mirror for the public registry. The mirror is generated
 * by GitHub Actions through the direct Postgres connection and is only used
 * when Supabase's REST service is unavailable.
 */
export async function getPublicRegistrySnapshot(retry = false): Promise<PublicRegistrySnapshot | null> {
  if (!retry && cached && cached.expiresAt > Date.now()) return cached.value;

  const cloudflareSnapshot = await getCloudflareRegistrySnapshot<PublicRegistrySnapshot>();
  if (cloudflareSnapshot) {
    const value = cloudflareSnapshot as PublicRegistrySnapshot;
    if (!hasAccuracyGateAttestation(value.inventory?.publication)) return null;
    cached = { expiresAt: Date.now() + SNAPSHOT_TTL_MS, value };
    return value;
  }

  // The Worker has a compact index. Never download the monolithic emergency
  // mirror on a cold request, even if the asset itself is unavailable.
  const assets = registryAssets();
  if (assets) {
    const value = await registryIndex(assets);
    if (value) cached = { expiresAt: Date.now() + 30_000, value };
    return value;
  }
  const url = process.env.PUBLIC_REGISTRY_SNAPSHOT_URL || DEFAULT_SNAPSHOT_URL;
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Registry mirror returned ${response.status}`);
    const body = (await response.json()) as Partial<PublicRegistrySnapshot>;
    if (
      body.schema_version !== 1 ||
      typeof body.generated_at !== "string" ||
      !body.metrics ||
      !Array.isArray(body.feed) ||
      !body.inventory ||
      !hasAccuracyGateAttestation(body.inventory.publication) ||
      !Array.isArray(body.catalog) ||
      !body.benchmark ||
      !Array.isArray(body.benchmark.rows) ||
      !body.products ||
      typeof body.products !== "object"
    ) {
      throw new Error("Registry mirror has an unsupported shape");
    }
    cached = { expiresAt: Date.now() + SNAPSHOT_TTL_MS, value: body as PublicRegistrySnapshot };
    return cached.value;
  } catch {
    cached = { expiresAt: Date.now() + 30_000, value: null };
    return null;
  }
}

const activeCatalog = cache(() => getCloudflareRegistryPublication());
const productRead = cache(async function productRead(
  id: string,
  view: "summary" | "product",
): Promise<PublicRegistryProduct | null> {
  const assets = registryAssets();
  if (assets) {
    const active = await activeCatalog();
    // Only use a bundled product for the same publication, or as the
    // public emergency mirror when there is no readable D1 catalog.
    const asset = await registryProductAsset(assets,id,view,active?.id);
    if (asset || !active) return asset;
  }
  const proof = await getCloudflareRegistryProductWithProof<PublicRegistryProduct>(id, hasAccuracyGateAttestation);
  const candidate = proof.product;
  const cloudflareProduct = typeof candidate?.extension?.id === "string"
    && candidate.extension.id.toLowerCase() === id.toLowerCase()
    && Array.isArray(candidate.versions) && Array.isArray(candidate.scans) ? candidate : null;
  // A current active generation is authoritative, including for a miss or
  // invalid evidence. Never relabel an older public mirror as this generation.
  if (cloudflareProduct || proof.source === "active" || assets) return cloudflareProduct;
  const snapshot = await getPublicRegistrySnapshot();
  if (!snapshot) return null;
  if (process.env.PLAYWRIGHT_TEST_FIXTURES === "1" && id.toLowerCase() === "e2e.guest-scan") {
    const source = snapshot.products["github.copilot"];
    if (!source) return null;
    const latest = source.versions.find((item) => item.is_latest) || source.versions[0];
    if (!latest) return null;
    return {
      detail_state: "summary_only",
      extension: {
        ...source.extension,
        id: "e2e.guest-scan",
        name: "guest-scan",
        display_name: "Guest Scan Test Fixture",
        publisher: "E2E",
        latest_version: "1.0.0",
        latest_scan: null,
      },
      versions: [{ ...latest, extension_id: "e2e.guest-scan", version: "1.0.0", is_latest: true, latest_scan_id: null, scan_state: null, decision: null }],
      scans: [],
    };
  }
  const key = Object.keys(snapshot.products).find(
    (candidate) => candidate.toLowerCase() === id.toLowerCase(),
  );
  return key ? snapshot.products[key] : null;
});

export function getPublicRegistryProduct(id:string, view:"summary"|"product"="product") {
  return productRead(id,view);
}
