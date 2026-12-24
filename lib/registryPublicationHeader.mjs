// The exact-report read only needs the generation's attestation, not its
// complete inventory. Keep the new header bounded and independently validated.
const fields = [
  "release_id", "policy_version", "ruleset_version", "score_schema_version",
  "scanner_build", "accuracy_gate_corpus_id", "accuracy_gate_corpus_version",
  "accuracy_gate_sha256",
];
export const MAX_REGISTRY_PUBLICATION_HEADER_BYTES = 8192;

/** @param {unknown} value */
export function compactRegistryPublicationHeader(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  /** @type {Record<string, unknown>} */
  const source = value;
  /** @type {Record<string, string>} */
  const result = {};
  for (const field of fields) {
    const item = source[field];
    if (typeof item !== "string" || !item.trim()) return null;
    result[field] = item;
  }
  if (!/^[0-9a-f]{40}$/i.test(result.scanner_build) || !/^[0-9a-f]{64}$/.test(result.accuracy_gate_sha256)) return null;
  if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_REGISTRY_PUBLICATION_HEADER_BYTES) return null;
  return result;
}
