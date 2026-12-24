import { createHash } from "node:crypto";
import { compactRegistryPublicationHeader } from "../lib/registryPublicationHeader.mjs";

const sectionKeys = ["metrics", "feed", "inventory", "history", "catalog", "benchmark"];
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
    WHERE publication_id=s.publication_id AND section='publication' AND chunk_index=0) AS publication_header
FROM registry_publication_state s WHERE s.state_key='active' LIMIT 1;
`;

export function expectedRegistryPublication(snapshot, { legacy = false } = {}) {
  const header = compactRegistryPublicationHeader(snapshot.inventory?.publication);
  if (!header) throw new Error("Expected snapshot has no valid compact publication identity.");
  return {
    expectedSectionChunks: sectionKeys.reduce((total, section) => total + countChunks(snapshot[section]), 0) + (legacy ? 0 : 1),
    expectedProductChunks: Object.values(snapshot.products || {}).reduce((total, product) => total + countChunks(product), 0),
    expectedSections: sectionKeys.length + (legacy ? 0 : 1),
    expectedProducts: Object.keys(snapshot.products || {}).length,
    scannerBuild: header.scanner_build,
    snapshotDigest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 16),
    // Only explicit historical verification accepts six sections. New imports
    // must have their own header and cannot pass by resembling legacy data.
    publicationHeader: legacy ? null : header,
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
    if (expected.expectedSections !== sectionKeys.length || row.publication_header != null) throw new Error("Unexpected header in explicitly verified legacy generation.");
    return row;
  }
  if (expected.expectedSections !== sectionKeys.length + 1) throw new Error("Invalid expected header section count.");
  let header;
  try { header = JSON.parse(row.publication_header); } catch { throw new Error("Active registry publication header is malformed."); }
  const compact = compactRegistryPublicationHeader(header);
  if (!compact || Object.keys(header).length !== Object.keys(compact).length
    || JSON.stringify(compact) !== JSON.stringify(expected.publicationHeader)) {
    throw new Error("Active registry publication header does not match the snapshot attestation.");
  }
  return row;
}
