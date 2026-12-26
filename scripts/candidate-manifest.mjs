import { createHash } from "node:crypto";

const SCHEMA_VERSION = 1;
const MAX_CANDIDATES = 10_000;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const shaPattern = /^[0-9a-f]{64}$/;
const buildPattern = /^[0-9a-f]{40}$/;
const extensionPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const versionPattern = /^[0-9][0-9A-Za-z.+-]{0,127}$/;
const sourceValues = new Set(["marketplace", "d1-catalog", "openvsx"]);
const registryValues = new Set(["vs-marketplace", "openvsx", "unknown"]);
const observationValues = new Set(["upstream", "catalog-cache"]);
const changeValues = new Set(["initial", "new", "version-changed", "build-changed", "unchanged", "unknown"]);
const candidateFields = new Set(["extensionId", "version", "rank", "source", "registry", "observation", "change"]);
const manifestFields = new Set(["schema_version", "scanner_build", "generated_at", "previous_sha256", "candidates", "summary"]);

function assertV1Fields(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.has(key))) {
    throw new Error(`Unsupported v1 ${label} metadata; exact artifact or generation claims require a compatible schema.`);
  }
}

export function manifestDigest(content) {
  return createHash("sha256").update(content).digest("hex");
}

function normalizedCandidate(raw) {
  assertV1Fields(raw, candidateFields, "candidate");
  const { extensionId, version, rank, source } = raw ?? {};
  const registry = raw?.registry ?? (source === "marketplace" ? "vs-marketplace" : source === "openvsx" ? "openvsx" : "unknown");
  const observation = raw?.observation ?? (source === "marketplace" || source === "openvsx" ? "upstream" : "catalog-cache");
  if (typeof extensionId !== "string" || extensionId.length > 255 || !extensionPattern.test(extensionId)
    || typeof version !== "string" || !versionPattern.test(version)
    || !Number.isSafeInteger(rank) || rank < 0 || !sourceValues.has(source)
    || !registryValues.has(registry) || !observationValues.has(observation)) {
    throw new Error("Invalid candidate identity, version, rank, source or observation in manifest.");
  }
  if ((source === "marketplace" && registry !== "vs-marketplace") || (source === "openvsx" && registry !== "openvsx")) {
    throw new Error("Candidate source and registry disagree.");
  }
  // Cached catalog entries are never claimed as observations from upstream.
  if (observation === "upstream" && (source === "d1-catalog" || registry === "unknown")) {
    throw new Error("Candidate claims upstream observation without a known source.");
  }
  return { extensionId, version, rank, source, registry, observation };
}

function normalizeDistinct(candidates) {
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > MAX_CANDIDATES) {
    throw new Error("Candidate manifest must contain 1 to 10,000 candidates.");
  }
  const ids = new Set();
  return candidates.map(raw => {
    const candidate = normalizedCandidate(raw);
    const key = candidate.extensionId.toLowerCase();
    if (ids.has(key)) throw new Error("Candidate manifest contains duplicate extension identities.");
    ids.add(key);
    return candidate;
  });
}

/**
 * A planning manifest is an ordered, exact list of artifacts, not publication
 * evidence. Comparing plans identifies release metadata changes; unchanged
 * items remain in the list because prior plans do not establish scan success.
 */
export function buildCandidateManifest({ scannerBuild, candidates, previous = null, previousSha = null, observedAt = new Date().toISOString() }) {
  if (!buildPattern.test(scannerBuild)) throw new Error("Invalid candidate manifest scanner build.");
  if ((previous !== null) !== (previousSha !== null) || (previousSha !== null && !shaPattern.test(previousSha))) {
    throw new Error("Previous candidate manifest requires its pinned SHA-256.");
  }
  const priorById = new Map((previous?.candidates ?? []).map(item => [item.extensionId.toLowerCase(), item]));
  const items = normalizeDistinct(candidates).map(item => {
    const prior = priorById.get(item.extensionId.toLowerCase());
    let change = "initial";
    if (previous) {
      if (!prior) change = "new";
      else if (prior.registry !== item.registry || item.observation !== "upstream" || prior.observation !== "upstream") change = "unknown";
      else if (item.version !== prior.version) change = "version-changed";
      else if (previous.scanner_build !== scannerBuild) change = "build-changed";
      else change = "unchanged";
    }
    return { ...item, change };
  });
  const currentIds = new Set(items.map(item => item.extensionId.toLowerCase()));
  const changes = Object.fromEntries([...changeValues].map(change => [change, items.filter(item => item.change === change).length]));
  // Stable sort: only confirmed changes lead; within each class preserve
  // canonical rank order. Do not drop cached/unchanged candidates.
  const priority = { "version-changed": 0, new: 0, "build-changed": 0, initial: 1, unknown: 1, unchanged: 2 };
  items.sort((left, right) => priority[left.change] - priority[right.change]);
  return {
    schema_version: SCHEMA_VERSION,
    scanner_build: scannerBuild,
    generated_at: observedAt,
    previous_sha256: previousSha,
    candidates: items,
    summary: {
      distinct_candidates: items.length,
      upstream_observed: items.filter(item => item.observation === "upstream").length,
      ...changes,
      not_in_current_plan: [...priorById.keys()].filter(key => !currentIds.has(key)).length,
    },
  };
}

export function encodeCandidateManifest(manifest) {
  return JSON.stringify(manifest, null, 2) + "\n";
}

export function readCandidateManifest(content, expectedSha, expectedBuild = null) {
  if (Buffer.byteLength(content, "utf8") > MAX_MANIFEST_BYTES) throw new Error("Candidate manifest exceeds its size limit.");
  if (!shaPattern.test(expectedSha)) throw new Error("A full pinned candidate manifest SHA-256 is required.");
  if (manifestDigest(content) !== expectedSha) throw new Error("Candidate manifest SHA-256 mismatch.");
  const manifest = JSON.parse(content);
  assertV1Fields(manifest, manifestFields, "manifest");
  if (manifest?.schema_version !== SCHEMA_VERSION || !buildPattern.test(manifest.scanner_build)
    || (expectedBuild !== null && manifest.scanner_build !== expectedBuild)) {
    throw new Error("Candidate manifest schema or scanner build mismatch.");
  }
  const items = normalizeDistinct(manifest.candidates);
  if (manifest.candidates.some(item => !changeValues.has(item.change))) throw new Error("Invalid candidate manifest change classification.");
  return { ...manifest, candidates: items.map((item, index) => ({ ...item, change: manifest.candidates[index].change })) };
}
