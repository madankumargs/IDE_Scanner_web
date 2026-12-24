import { compactArtifactIdentity } from "./publicReportEvidence.mjs";
import { gateTargetPlatform, parseGateRelationshipReview, projectGateRelationshipReview } from "./gateRelationshipReview.mjs";

export const REGISTRY_EXTENSION_METADATA_INDEX = "extension-meta-index";
export const MAX_EXTENSION_METADATA_CHUNKS = 64;
export const REGISTRY_METADATA_CHUNK_CHARS = 80_000;
const idPattern = /^[a-z0-9_-]+\.[a-z0-9_.-]+$/;
const digestPattern = /^[a-f0-9]{64}$/i;
const decisions = new Set(["allow", "review", "block"]);
const registryName = value => value === "vs-marketplace" || value === "openvsx" ? value : undefined;
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const key = value => typeof value === "string" ? value.toLowerCase() : "";
export const extensionMetadataSection = id => "extension-meta:" + key(id);

function compactCatalog(row) {
  if (!row || !idPattern.test(key(row.id))) return null;
  const result = {};
  for (const field of [
    "id", "name", "display_name", "publisher", "description", "registry",
    "icon_url", "repository_url", "last_published_at", "latest_version", "scan_support_reason",
  ]) if (typeof row[field] === "string" || row[field] === null) result[field] = row[field];
  for (const field of ["publisher_verified", "scan_supported"]) if (typeof row[field] === "boolean") result[field] = row[field];
  for (const field of ["installs", "rating", "catalog_rank"]) if (typeof row[field] === "number" && Number.isFinite(row[field])) result[field] = row[field];
  return result;
}

function compactIdentity(value) {
  const source = object(value);
  const projected = compactArtifactIdentity(source);
  const result = {};
  for (const field of ["extension_id", "version", "sha256", "original_registry_artifact", "verified", "signature"]) {
    if (projected[field] !== undefined) result[field] = projected[field];
  }
  const targetPlatform = gateTargetPlatform(projected.target_platform);
  if (targetPlatform) result.target_platform = targetPlatform;
  if (source.registry != null) result.registry = registryName(source.registry) || "";
  return result;
}

function compactItem(item, productScan, preserveGateProjection = false) {
  if (!idPattern.test(key(item.extension_id)) || typeof item.scan_id !== "string" || !item.scan_id
    || typeof item.version !== "string" || !item.version || !digestPattern.test(String(item.artifact_sha256 || ""))
    || !decisions.has(item.decision)) throw new Error("Invalid exact release identity in public extension metadata.");
  const result = {
    scan_id: item.scan_id, extension_id: item.extension_id, version: item.version,
    artifact_sha256: item.artifact_sha256, decision: item.decision,
    coverage_percent: typeof item.coverage_percent === "number" && Number.isFinite(item.coverage_percent) ? item.coverage_percent : -1,
  };
  for (const field of ["decision_reason", "public_outcome", "severity", "scanned_at"]) {
    if (typeof item[field] === "string") result[field] = item[field];
  }
  if (typeof item.required_providers_complete === "boolean") result.required_providers_complete = item.required_providers_complete;
  const coverage = object(item.analysis_coverage);
  const summaryCoverage = {};
  if (typeof coverage.required_providers_complete === "boolean") summaryCoverage.required_providers_complete = coverage.required_providers_complete;
  for (const field of ["coverage_percent", "executable_file_coverage_percent", "discovered_files"]) {
    if (typeof coverage[field] === "number" && Number.isFinite(coverage[field])) summaryCoverage[field] = coverage[field];
  }
  if (Object.keys(summaryCoverage).length) result.analysis_coverage = summaryCoverage;
  const matched = object(item.capability_assessment).matched;
  if (Array.isArray(matched)) result.capability_assessment = { matched: matched.filter(name => typeof name === "string") };
  // Match the exact public product's identity; never infer a registry from
  // the catalog's current provider. Preserve explicit contradictory flags.
  const identity = compactIdentity(productScan?.artifact_identity ?? item.artifact_identity);
  const itemRegistry = registryName(item.registry);
  if (itemRegistry && identity.registry != null && itemRegistry !== identity.registry) identity.verified = false;
  if (itemRegistry && identity.registry == null) identity.registry = itemRegistry;
  if (Object.keys(identity).length) result.artifact_identity = identity;
  if (registryName(identity.registry)) result.registry = identity.registry;
  const review = productScan ? projectGateRelationshipReview(productScan)
    : preserveGateProjection ? parseGateRelationshipReview(item.gate_relationship_review) : null;
  if (preserveGateProjection && item.gate_relationship_review !== undefined && !review) throw new Error("Invalid gate relationship evidence.");
  if (review) result.gate_relationship_review = review;
  return result;
}

export function buildExtensionMetadataSections(snapshot) {
  const groups = new Map();
  const scans = new Map();
  for (const [id, product] of Object.entries(snapshot.products || {})) {
    for (const entry of Array.isArray(product.scans) ? product.scans : []) {
      const scan = object(entry.scan);
      if (typeof scan.id === "string" && key(scan.extension_id) === key(id) && scan.version === entry.version) {
        const scanKey = JSON.stringify([key(id), entry.version, scan.id, scan.artifact_sha256]);
        scans.set(scanKey, scan);
      }
    }
  }
  for (const item of snapshot.inventory.items) {
    const id = key(item.extension_id);
    const scan = scans.get(JSON.stringify([id, item.version, item.scan_id, item.artifact_sha256]));
    const compact = compactItem(item, scan);
    if (!groups.has(id)) groups.set(id, { schema_version: 1, extension_id: id, catalog: null, items: [] });
    groups.get(id).items.push(compact);
  }
  // Publish one catalog projection per extension with a published report,
  // not a second copy of every discovered (potentially 70k) catalog entry.
  for (const row of Array.isArray(snapshot.catalog) ? snapshot.catalog : []) {
    const group = groups.get(key(row.id));
    if (group && group.catalog === null) group.catalog = compactCatalog(row);
  }
  const marker = { schema_version: 1, extension_count: groups.size, release_count: snapshot.inventory.items.length };
  const sections = [[REGISTRY_EXTENSION_METADATA_INDEX, marker]];
  for (const [id, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (JSON.stringify(group).length > MAX_EXTENSION_METADATA_CHUNKS * REGISTRY_METADATA_CHUNK_CHARS) {
      throw new Error("Public extension metadata exceeds bounded shard size: " + id);
    }
    sections.push([extensionMetadataSection(id), group]);
  }
  return sections;
}

/** Validate the marker without conflating a missing old marker with malformed new metadata. */
export function validateExtensionMetadataIndex(value) {
  const source = object(value);
  return source.schema_version === 1 && Number.isSafeInteger(source.extension_count) && source.extension_count > 0
    && Number.isSafeInteger(source.release_count) && source.release_count >= source.extension_count
    && Object.keys(source).length === 3 ? source : null;
}

/** Reproject known fields only; no raw report, provider or file records can reach the summary. */
export function parseExtensionMetadata(value, requested) {
  const source = object(value);
  const id = key(requested);
  if (source.schema_version !== 1 || source.extension_id !== id || !idPattern.test(id)
    || !Array.isArray(source.items) || !source.items.length) return null;
  const catalog = source.catalog === null ? null : compactCatalog(source.catalog);
  if (source.catalog !== null && (!catalog || key(catalog.id) !== id)) return null;
  try {
    const items = source.items.map(item => {
      if (key(item.extension_id) !== id) throw new Error("Wrong extension metadata.");
      return compactItem(item, undefined, true);
    });
    return { schema_version: 1, extension_id: id, catalog, items };
  } catch {
    return null;
  }
}

/** Project only the requested extension from an older generation's own metadata. */
export function projectLegacyExtensionMetadata(catalog, inventory, requested) {
  const id = key(requested);
  if (!idPattern.test(id) || !Array.isArray(inventory?.items)) return null;
  const entries = Array.isArray(catalog) ? catalog : Array.isArray(catalog?.catalog) ? catalog.catalog : [];
  const row = entries.find(item => key(item.id) === id);
  const items = inventory.items.filter(item => key(item.extension_id) === id).map(item => compactItem(item));
  if (!row && !items.length) return null;
  return { schema_version: 1, extension_id: id, catalog: compactCatalog(row), items };
}
