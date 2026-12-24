// Compact exact-release relationship evidence for public gate decisions.
// No raw declaration/resolution records escape the attested product.
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const idPattern = /^[a-z0-9_-]+\.[a-z0-9_.-]+$/;
const versionPattern = /^[\w.+-]{1,64}$/;
const shaPattern = /^[a-f0-9]{64}$/i;
function relationKey(value) {
  const row = object(value);
  const id = typeof row.extension_id === "string" ? row.extension_id.toLowerCase() : "";
  return idPattern.test(id) && typeof row.relationship === "string" && row.relationship.length > 0
    ? JSON.stringify([id, row.relationship]) : null;
}
export function parseGateRelationshipReview(value) {
  const row = object(value);
  if (!Number.isSafeInteger(row.declared) || row.declared < 0 ||
      !Number.isSafeInteger(row.scanned) || row.scanned < 0 || row.scanned > row.declared ||
      typeof row.required !== "boolean" || row.required !== (row.declared > 0)) return null;
  return { declared: row.declared, scanned: row.scanned, required: row.required };
}
export function projectGateRelationshipReview(scan) {
  const relations = object(object(scan?.artifact_inventory).extension_relationship_inventory);
  // Missing declarations/resolution aren't affirmative proof of no children.
  if (!Array.isArray(relations.entries) || !Array.isArray(relations.resolution)) return null;
  const declared = new Set(), resolved = new Map();
  for (const entry of relations.entries) {
    const key = relationKey(entry);
    if (!key || declared.has(key)) return null;
    declared.add(key);
  }
  for (const value of relations.resolution) {
    const key = relationKey(value);
    if (!key || !declared.has(key)) return null;
    if (resolved.has(key)) return null;
    const item = object(value);
    resolved.set(key, item.status === "scanned" && typeof item.resolved_extension_id === "string" &&
      item.resolved_extension_id.toLowerCase() === String(item.extension_id).toLowerCase() &&
      typeof item.resolved_version === "string" &&
      versionPattern.test(item.resolved_version) && typeof item.resolved_artifact_sha256 === "string" &&
      shaPattern.test(item.resolved_artifact_sha256));
  }
  const scanned = [...resolved.values()].filter(Boolean).length;
  // Scanner "scanned" denotes acquisition, not a current completed child
  // policy attestation. No child decision fan-out is allowed here. A declared
  // relationship therefore always requires separate review, even with an
  // exact resolved acquisition identity.
  return { declared: declared.size, scanned, required: declared.size > 0 };
}

/** Only a reported concrete platform can bind a candidate to a gate result. */
export function gateTargetPlatform(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(value)
    && !["unknown", "unspecified", "none", "null"].includes(value.toLowerCase()) ? value : null;
}
