import { analyzerCompletion, compactArtifactIdentity, compactPublicCoverage } from "./publicReportEvidence.mjs";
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
  for (const field of ["extension_id", "version", "sha256", "original_registry_artifact", "verified", "registry_integrity_mismatch", "signature"]) {
    if (projected[field] !== undefined) result[field] = projected[field];
  }
  const targetPlatform = gateTargetPlatform(projected.target_platform);
  if (targetPlatform) result.target_platform = targetPlatform;
  if (source.registry != null) result.registry = registryName(source.registry) || "";
  return result;
}

function mergeExactIdentity(item, productScan) {
  const inventory = compactIdentity(item.artifact_identity);
  const product = compactIdentity(productScan?.artifact_identity);
  // Older summaries can carry negative identity evidence on the scan itself.
  // Preserve those signals when projecting to the compact artifact identity.
  const roots = [compactIdentity(item), compactIdentity(productScan)];
  const identity = { ...inventory, ...product };
  const same = (field, left, right) => field === "sha256" || field === "extension_id" ? key(left) === key(right) : left === right;
  for (const field of ["extension_id","version","sha256","registry","target_platform"]) {
    if (inventory[field] != null && product[field] != null && !same(field,inventory[field],product[field])) identity.verified=false;
  }
  for (const source of [inventory,product,...roots]) {
    if (source.registry_integrity_mismatch === true) identity.registry_integrity_mismatch = true;
    if ((source.extension_id != null && key(source.extension_id)!==key(item.extension_id)) ||
      (source.version != null && source.version!==item.version) ||
      (source.sha256 != null && key(source.sha256)!==key(item.artifact_sha256))) identity.verified=false;
    for (const field of ["verified","original_registry_artifact"]) if (source[field]===false) identity[field]=false;
  }
  const signatures=[inventory,product,...roots].map(source=>object(source.signature));
  const signature=Object.assign({},...signatures);
  if(signatures.some(source=>source.metadata_matches_artifact===false))signature.metadata_matches_artifact=false;
  const integrities=signatures.map(source=>object(source.package_integrity));
  if(integrities.some(source=>Object.keys(source).length))signature.package_integrity=Object.assign({},...integrities,
    integrities.some(source=>source.matched===false)?{matched:false}:{},
    integrities.some(source=>source.metadata_mismatch===true)?{metadata_mismatch:true}:{});
  if(Object.keys(signature).length)identity.signature=signature;
  return identity;
}
/** The current inventory normally contains compact completion flags. Older
 * or malformed rows can still contain raw provider/status evidence. Detect
 * explicit negative evidence before projecting away those fields. The
 * temporary complete status is only a negative-signal check, never a
 * positive completion inference for inventory without an explicit flag. */
function rawInventoryCompletionFailure(item) {
  const coverage=object(item.analysis_coverage);
  if (item.required_providers_complete===false||analyzerCompletion({...item,analysis_status:item.analysis_status ?? "complete"},coverage)==="Incomplete") return true;
  for (const field of ["required_providers","completed_required_providers"]) {
    const value=coverage[field];
    if(value!=null&&(!Array.isArray(value)||value.some(name=>typeof name!=="string"||!name.trim())))return true;
  }
  for(const source of [coverage.providers,item.provider_coverage]){
    for(const raw of Object.values(object(source))){
      const provider=object(raw),status=typeof raw==="string"?raw:provider.status;
      if(status!=null&&(!["complete","completed","success"].includes(key(status).trim())))return true;
    }
  }
  return false;
}
function canProjectGateClearance(item, productScan, projected) {
  if(!productScan||item.decision!=="allow"||productScan.decision!=="allow"||productScan.analysis_status!=="complete")return false;
  const itemCoverage=object(item.analysis_coverage),productCoverage=compactPublicCoverage(productScan);
  const requiredItem=itemCoverage.required_providers_complete!==false&&item.required_providers_complete!==false&&
    (itemCoverage.required_providers_complete===true||item.required_providers_complete===true);
  const allMeasures=[item.coverage_percent,productScan.coverage_percent,itemCoverage.coverage_percent,
    itemCoverage.executable_file_coverage_percent,productCoverage.coverage_percent,productCoverage.executable_file_coverage_percent].filter(value=>value!=null);
  const identity=object(projected.artifact_identity),signature=object(identity.signature);
  const negativeOutcome=value=>["investigate","confirmed_threat","preventive_block","incomplete"].includes(key(value));
  return requiredItem&&!rawInventoryCompletionFailure(item)&&projected.required_providers_complete!==false&&
    object(projected.analysis_coverage).required_providers_complete!==false&&productCoverage.required_providers_complete===true&&allMeasures.length>0&&
    allMeasures.every(value=>value===100)&&item.coverage_percent===100&&productScan.coverage_percent===100&&
    itemCoverage.discovered_files!==0&&productCoverage.discovered_files!==0&&
    Boolean(registryName(identity.registry))&&identity.verified!==false&&identity.original_registry_artifact!==false&&
    signature.metadata_matches_artifact!==false&&object(signature.package_integrity).matched!==false&&
    !negativeOutcome(item.public_outcome)&&!negativeOutcome(productScan.public_outcome);
}
function compactItem(item, productScan, preserveGateProjection = false) {
  if (!idPattern.test(key(item.extension_id)) || typeof item.scan_id !== "string" || !item.scan_id
    || typeof item.version !== "string" || !item.version || !digestPattern.test(String(item.artifact_sha256 || ""))
    || !decisions.has(item.decision)) throw new Error("Invalid exact release identity in public extension metadata.");
  if (productScan && productScan.decision != null && productScan.decision !== item.decision) throw new Error("Public inventory and exact product decisions disagree.");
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
  if (productScan) {
    const productCoverage=compactPublicCoverage(productScan);
    if(productCoverage.required_providers_complete===false||summaryCoverage.required_providers_complete===false||item.required_providers_complete===false){
      summaryCoverage.required_providers_complete=false;result.required_providers_complete=false;
    }
    for(const field of ["coverage_percent","executable_file_coverage_percent"]){
      const productMeasure=productCoverage[field];
      if(productMeasure!=null)summaryCoverage[field]=typeof summaryCoverage[field]==="number"?Math.min(summaryCoverage[field],productMeasure):productMeasure;
    }
    if(typeof productScan.coverage_percent==="number")result.coverage_percent=Math.min(result.coverage_percent,productScan.coverage_percent);
    if(productCoverage.discovered_files===0)summaryCoverage.discovered_files=0;
  }
  const rawCompletionFailed=rawInventoryCompletionFailure(item);
  if(rawCompletionFailed){
    summaryCoverage.required_providers_complete=false;result.required_providers_complete=false;
  }
  if (Object.keys(summaryCoverage).length) result.analysis_coverage = summaryCoverage;
  const matched = object(item.capability_assessment).matched;
  if (Array.isArray(matched)) result.capability_assessment = { matched: matched.filter(name => typeof name === "string") };
  // Match the exact public product's identity; never infer a registry from
  // the catalog's current provider. Preserve explicit contradictory flags.
  const identity = mergeExactIdentity(item, productScan);
  const itemRegistry = registryName(item.registry);
  if (itemRegistry && identity.registry != null && itemRegistry !== identity.registry) identity.verified = false;
  if (itemRegistry && identity.registry == null) identity.registry = itemRegistry;
  if (Object.keys(identity).length) result.artifact_identity = identity;
  if (registryName(identity.registry)) result.registry = identity.registry;
  const suppliedReview=preserveGateProjection?parseGateRelationshipReview(item.gate_relationship_review):null;
  if (preserveGateProjection && item.gate_relationship_review !== undefined && !suppliedReview) throw new Error("Invalid gate relationship evidence.");
  const review = rawCompletionFailed ? null : productScan ? (canProjectGateClearance(item,productScan,result)?projectGateRelationshipReview(productScan):null) : suppliedReview;
  if (review) result.gate_relationship_review = review;
  return result;
}

export function buildExtensionMetadataSections(snapshot) {
  const groups = new Map();
  const scans = new Map(), scanIds = new Map();
  for (const [id, product] of Object.entries(snapshot.products || {})) {
    for (const entry of Array.isArray(product.scans) ? product.scans : []) {
      const scan = object(entry.scan);
      if (typeof scan.id === "string" && key(scan.extension_id) === key(id) && scan.version === entry.version) {
        const scanKey = JSON.stringify([key(id), entry.version, scan.id, scan.artifact_sha256]);
        if(scans.has(scanKey)||scanIds.has(scan.id))throw new Error("Ambiguous duplicate public product scan identity.");
        scans.set(scanKey, scan);scanIds.set(scan.id,scanKey);
      }
    }
  }
  for (const item of snapshot.inventory.items) {
    const id = key(item.extension_id);
    const scan = scans.get(JSON.stringify([id, item.version, item.scan_id, item.artifact_sha256]));
    if(scanIds.has(item.scan_id)&&!scan)throw new Error("Public inventory and exact product scan identity disagree.");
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
