import { createHash } from "node:crypto";
import { compactRegistryPublicationHeader } from "../lib/registryPublicationHeader.mjs";

import { BASE_REGISTRY_SECTION_KEYS, registryPublicationSections } from "./registry-publication-sections.mjs";
import { REGISTRY_EXTENSION_METADATA_INDEX, validateExtensionMetadataIndex } from "../lib/publicRegistryExtensionMetadata.mjs";
import { SEO_INDEX_KEY, parseSeoManifest } from "../lib/seoPublication.mjs";
const chunkSize = 80000;
const countChunks = value => Math.max(1, Math.ceil(JSON.stringify(value).length / chunkSize));

// Exactly the current generation's header, not any similarly named old row.
export const REGISTRY_PUBLICATION_STATE_SQL = `
SELECT s.publication_id,
  (SELECT COUNT(*) FROM registry_section_chunks_v2 WHERE publication_id=s.publication_id) AS section_chunks,
  (SELECT COUNT(DISTINCT section) FROM registry_section_chunks_v2 WHERE publication_id=s.publication_id) AS sections,
  (SELECT COUNT(*) FROM registry_product_chunks_v2 WHERE publication_id=s.publication_id) AS product_chunks,
  (SELECT COUNT(DISTINCT extension_id) FROM registry_product_chunks_v2 WHERE publication_id=s.publication_id) AS products,
  (SELECT payload FROM registry_section_chunks_v2
    WHERE publication_id=s.publication_id AND section='publication' AND chunk_index=0) AS publication_header,
  (SELECT payload FROM registry_section_chunks_v2
    WHERE publication_id=s.publication_id AND section='extension-meta-index' AND chunk_index=0) AS metadata_index,
  (SELECT COUNT(DISTINCT section) FROM registry_section_chunks_v2
    WHERE publication_id=s.publication_id AND section LIKE 'extension-meta:%') AS metadata_sections,
  (SELECT payload FROM registry_section_chunks_v2
    WHERE publication_id=s.publication_id AND section='seo-index' AND chunk_index=0) AS seo_index,
  (SELECT COUNT(DISTINCT section) FROM registry_section_chunks_v2
    WHERE publication_id=s.publication_id AND section LIKE 'seo-page:%') AS seo_sections
FROM registry_publication_state s WHERE s.state_key='active' LIMIT 1;
`;

export function expectedRegistryPublication(snapshot, { legacy = false, metadata = true, seo = true } = {}) {
  const header = compactRegistryPublicationHeader(snapshot.inventory?.publication);
  if (!header) throw new Error("Expected snapshot has no valid compact publication identity.");
  const format = legacy ? "legacy" : metadata ? seo ? "seo" : "metadata" : "header";
  const sections = registryPublicationSections(snapshot, format);
  return {
    expectedSectionChunks: sections.reduce((total, [, value]) => total + countChunks(value), 0),
    expectedProductChunks: Object.values(snapshot.products || {}).reduce((total, product) => total + countChunks(product), 0),
    expectedSections: sections.length,
    expectedProducts: Object.keys(snapshot.products || {}).length,
    scannerBuild: header.scanner_build,
    snapshotDigest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 16),
    publicationHeader: legacy ? null : header,
    metadataIndex: sections.find(([name]) => name === REGISTRY_EXTENSION_METADATA_INDEX)?.[1] ?? null,
    seoIndex: sections.find(([name]) => name === SEO_INDEX_KEY)?.[1] ?? null,
  };
}

export function assertRegistryPublicationState(expected, row) {
  if (!row || typeof row.publication_id !== "string"
    || !row.publication_id.endsWith("-" + expected.snapshotDigest)
    || Number(row.sections) !== expected.expectedSections
    || Number(row.section_chunks) !== expected.expectedSectionChunks
    || Number(row.products) !== expected.expectedProducts
    || Number(row.product_chunks) !== expected.expectedProductChunks) {
    throw new Error("Active registry publication does not match the expected generation digest and chunk counts.");
  }
  if (expected.publicationHeader === null) {
    if (expected.expectedSections !== BASE_REGISTRY_SECTION_KEYS.length || row.publication_header != null
      || row.metadata_index != null || Number(row.metadata_sections) !== 0 || row.seo_index != null || Number(row.seo_sections) !== 0) throw new Error("Unexpected header in explicitly verified legacy generation.");
    return row;
  }
  let header;
  try { header = JSON.parse(row.publication_header); } catch { throw new Error("Active registry publication header is malformed."); }
  const compact = compactRegistryPublicationHeader(header);
  if (!compact || Object.keys(header).length !== Object.keys(compact).length
    || JSON.stringify(compact) !== JSON.stringify(expected.publicationHeader)) {
    throw new Error("Active registry publication header does not match the snapshot attestation.");
  }
  if (expected.metadataIndex === null) {
    if (expected.expectedSections !== BASE_REGISTRY_SECTION_KEYS.length + 1 || row.metadata_index != null
      || Number(row.metadata_sections) !== 0 || row.seo_index != null || Number(row.seo_sections) !== 0) throw new Error("Unexpected metadata in explicitly verified header-only generation.");
  } else {
    let marker;
    try { marker = JSON.parse(row.metadata_index); } catch { throw new Error("Active extension metadata index is malformed."); }
    if (!validateExtensionMetadataIndex(marker) || JSON.stringify(marker) !== JSON.stringify(expected.metadataIndex)
      || Number(row.metadata_sections) !== expected.metadataIndex.extension_count) {
      throw new Error("Active extension metadata index does not match the publication.");
    }
  }
  if (expected.seoIndex === null) {
    if (row.seo_index != null || Number(row.seo_sections) !== 0) throw new Error("Unexpected SEO index in explicitly verified historical generation.");
  } else {
    const manifest = parseSeoManifest(row.seo_index, row.publication_header);
    if (!manifest || JSON.stringify(JSON.parse(row.seo_index)) !== JSON.stringify(expected.seoIndex)
      || Number(row.seo_sections) !== manifest.pages.length) {
      throw new Error("Active SEO index does not match the snapshot attestation and exact page commitments.");
    }
  }
  return row;
}
