import { createHash } from "node:crypto";
import { compactRegistryPublicationHeader } from "../lib/registryPublicationHeader.mjs";
import { SEO_PAGE_SIZE, SEO_MAX_PAGES, SEO_MAX_BYTES, SEO_INDEX_KEY, seoPageKey, validSeoEntry, isIndexablePublicScan } from "../lib/seoPublication.mjs";

const digest = (payload) => createHash("sha256").update(payload).digest("hex");

export function buildSeoPublicationSections(snapshot) {
  const publication = compactRegistryPublicationHeader(snapshot?.inventory?.publication);
  if (!publication) throw new Error("SEO publication requires the same accuracy attestation as the public registry.");
  // Validate only the already-published snapshot, never perform per-extension
  // database/report reads at crawl time. The inventory and product identities
  // must agree with the catalog's canonical provider and exact version.
  const catalog = new Map();
  for (const entry of snapshot.catalog || []) {
    const key = String(entry?.id || "").toLowerCase();
    if (key) catalog.set(key, catalog.has(key) ? null : entry);
  }
  const products = new Map();
  for (const [key, product] of Object.entries(snapshot.products || {})) {
    const normalized = key.toLowerCase();
    products.set(normalized, products.has(normalized) ? null : product);
  }
  const entries = new Map();
  for (const item of snapshot.inventory?.items || []) {
    if (!item || !["allow", "review", "block"].includes(item.decision) || item.public_outcome === "incomplete"
      || item.assessment_current === false || item.coverage_percent !== 100) continue;
    const id = String(item.extension_id || "");
    const c = catalog.get(id.toLowerCase());
    const product = products.get(id.toLowerCase());
    if (!c || !product || c.id !== product.extension?.id
      || c.id.toLowerCase() !== id.toLowerCase() || c.registry !== product.extension.registry
      || !product.versions?.some(row => row.version === item.version)) continue;
    const scans = (product.scans || []).filter(({ version, scan }) => version === item.version
      && scan?.id === item.scan_id && scan?.artifact_sha256 === item.artifact_sha256);
    if (scans.length !== 1) continue;
    const scan = scans[0].scan;
    const identity = scan.artifact_identity || {};
    const registry = identity.registry;
    if (identity.sha256 && identity.sha256 !== item.artifact_sha256
      || identity.extension_id && String(identity.extension_id).toLowerCase() !== id.toLowerCase()
      || identity.version && identity.version !== item.version
      || scan.decision !== item.decision || scan.coverage_percent !== 100) continue;
    if (!isIndexablePublicScan(scan) || registry !== c.registry
      || item.registry && item.registry !== registry
      || String(scan.extension_id || "").toLowerCase() !== id.toLowerCase() || scan.version !== item.version) continue;
    const time = Date.parse(item.scanned_at);
    const generated = Date.parse(snapshot.generated_at || "");
    const lastModified = Number.isFinite(time) && Number.isFinite(generated) && time <= generated
      ? new Date(time).toISOString() : undefined;
    const entry = { id: c.id, version: item.version, scanId: item.scan_id, artifactSha256: item.artifact_sha256,
      registry, ...(lastModified ? { lastModified } : {}) };
    if (!validSeoEntry(entry)) continue;
    const key = entry.id.toLowerCase() + "@" + entry.version;
    // A single canonical URL cannot identify two report IDs/digests.
    if (entries.has(key) && JSON.stringify(entries.get(key)) !== JSON.stringify(entry)) entries.set(key, null);
    else if (!entries.has(key)) entries.set(key, entry);
  }
  const rows = [...entries.values()].filter(Boolean).sort((a, b) =>
    a.id.toLowerCase().localeCompare(b.id.toLowerCase(), "en") || a.version.localeCompare(b.version, "en"));
  if (rows.length > SEO_PAGE_SIZE * SEO_MAX_PAGES) throw new Error("SEO publication exceeds independently bounded sitemap pages.");
  const pageSections = [];
  const hashes = [];
  for (let offset = 0; offset < rows.length; offset += SEO_PAGE_SIZE) {
    const page = rows.slice(offset, offset + SEO_PAGE_SIZE);
    const payload = JSON.stringify(page);
    if (Buffer.byteLength(payload) > SEO_MAX_BYTES) throw new Error("SEO sitemap page exceeds the bounded payload.");
    hashes.push(digest(payload));
    pageSections.push([seoPageKey(pageSections.length), page]);
  }
  const manifest = { schemaVersion: 1, entryCount: rows.length, publication, pages: hashes };
  if (Buffer.byteLength(JSON.stringify(manifest)) > SEO_MAX_BYTES) throw new Error("SEO sitemap index exceeds the bounded payload.");
  return [[SEO_INDEX_KEY, manifest], ...pageSections];
}
