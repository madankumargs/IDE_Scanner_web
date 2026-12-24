import { compactRegistryPublicationHeader } from "./registryPublicationHeader.mjs";

export const SEO_PAGE_SIZE = 100;
export const SEO_MAX_PAGES = 1000;
export const SEO_MAX_BYTES = 80_000;
export const SEO_INDEX_KEY = "seo-index";
export function publicReleasePath(id, version) {
  return "/extensions/" + encodeURIComponent(id) + "/versions/" + encodeURIComponent(version);
}
export const seoPageKey = (page) => "seo-page:" + page;
const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-z0-9_-]{1,128}\.[a-z0-9_.-]{1,128}$/i;
const versionPattern = /^[0-9][0-9A-Za-z.+-]{0,127}$/;
const scanPattern = /^[a-z0-9_-]{1,200}$/i;
const registryPattern = /^(vs-marketplace|openvsx)$/;
const bytes = (value) => new TextEncoder().encode(value).length;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);

export function parseSeoManifest(payload, attestationPayload) {
  if (typeof payload !== "string" || typeof attestationPayload !== "string"
    || bytes(payload) > SEO_MAX_BYTES || bytes(attestationPayload) > 8192) return null;
  try {
    const value = JSON.parse(payload);
    const header = compactRegistryPublicationHeader(JSON.parse(attestationPayload));
    const proof = compactRegistryPublicationHeader(value?.publication);
    if (!header || !proof || JSON.stringify(header) !== JSON.stringify(proof)
      || value.schemaVersion !== 1 || !Number.isSafeInteger(value.entryCount)
      || value.entryCount < 0 || value.entryCount > SEO_MAX_PAGES * SEO_PAGE_SIZE
      || !Array.isArray(value.pages) || value.pages.length !== Math.ceil(value.entryCount / SEO_PAGE_SIZE)
      || value.pages.some(hash => typeof hash !== "string" || !digestPattern.test(hash))) return null;
    return { entryCount: value.entryCount, pages: value.pages, publication: proof };
  } catch { return null; }
}

export function isIndexablePublicScan(scan) {
  const identity = record(scan?.artifact_identity) ? scan.artifact_identity : {};
  const signature = record(identity.signature) ? identity.signature : {};
  const integrity = record(signature.package_integrity) ? signature.package_integrity : {};
  // Match the public verdict's explicit identity contradiction policy. Missing
  // flags do not prove failure; an unsupported detached signing mechanism is
  // not itself a package-integrity mismatch.
  return scan?.analysis_status === "complete"
    && /^[a-f0-9]{64}$/i.test(String(scan.artifact_sha256 || ""))
    && scan.assessment_current !== false
    && scan.public_outcome !== "incomplete"
    && (!scan.report_notice || scan.report_notice.state === "resolved")
    && identity.original_registry_artifact !== false
    && identity.verified !== false
    && signature.metadata_matches_artifact !== false
    && integrity.matched !== false;
}

export function validSeoEntry(value) {
  if (!record(value) || typeof value.id !== "string" || !idPattern.test(value.id)
    || typeof value.version !== "string" || !versionPattern.test(value.version)
    || typeof value.scanId !== "string" || !scanPattern.test(value.scanId)
    || typeof value.artifactSha256 !== "string" || !digestPattern.test(value.artifactSha256)
    || typeof value.registry !== "string" || !registryPattern.test(value.registry)) return false;
  if (value.lastModified != null && (typeof value.lastModified !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.lastModified)
    || !Number.isFinite(Date.parse(value.lastModified))
    || new Date(value.lastModified).toISOString() !== value.lastModified)) return false;
  return true;
}

export function parseSeoPage(payload, expectedCount) {
  if (typeof payload !== "string" || bytes(payload) > SEO_MAX_BYTES
    || !Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > SEO_PAGE_SIZE) return null;
  try {
    const value = JSON.parse(payload);
    if (!Array.isArray(value) || value.length !== expectedCount || value.some(row => !validSeoEntry(row))) return null;
    const keys = value.map(row => row.id.toLowerCase() + "@" + row.version);
    if (new Set(keys).size !== keys.length) return null;
    return value.map(({ id, version, scanId, artifactSha256, registry, lastModified }) => ({
      id, version, scanId, artifactSha256, registry, ...(lastModified ? { lastModified } : {}),
    }));
  } catch { return null; }
}
