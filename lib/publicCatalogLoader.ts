import 'server-only';
import { cache } from 'react';
import { registryDb } from '@/lib/cloudflareRegistry';
import { registryAssets, registryIndex } from '@/lib/registryAssets';
import { hasAccuracyGateAttestation } from '@/lib/publicationHealth';
import { attachPublicAssessments } from '@/lib/publicAssessmentNotices';
import { assessmentTotalsAvailable, currentAssessmentTotals } from '@/lib/publicAssessment';
import type { PublicInventory, PublicInventoryItem } from '@/lib/productData';

const MAX_CHUNKS = 256;
const MAX_ROWS = 10000;
const MAX_SNAPSHOT_BYTES = 48_000_000;
type Chunk = { section: string; chunk_index: number | null; payload: string | null; publication_id: string };
type Catalog = { inventory: PublicInventory; history: PublicInventoryItem[] };

/** Validate whole sections before using any rows or counts. */
export function validatePublicCatalog(inventory: PublicInventory | null, history: PublicInventoryItem[] | null): Catalog | null {
  if (!inventory || !hasAccuracyGateAttestation(inventory.publication) || !Array.isArray(inventory.items)
    || !Array.isArray(history) || !Number.isSafeInteger(inventory.totals?.releases)
    || inventory.totals.releases !== inventory.items.length || history.length < inventory.items.length
    || inventory.items.length > MAX_ROWS || history.length > MAX_ROWS) return null;
  for (const rows of [inventory.items, history]) {
    const ids = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row.scan_id !== 'string' || !row.scan_id || typeof row.extension_id !== 'string' || !row.extension_id || typeof row.version !== 'string'
        || typeof row.display_name !== 'string' || typeof row.publisher !== 'string'
        || typeof row.severity !== 'string' || typeof row.scanned_at !== 'string'
        || typeof row.decision_reason !== 'string' || !['allow','review','block','incomplete'].includes(row.decision)
        || ids.has(row.scan_id)) return null;
      ids.add(row.scan_id);
    }
  }
  const historyById = new Map(history.map(row => [row.scan_id, row]));
  if (inventory.items.some(row => {
    const other = historyById.get(row.scan_id);
    return !other || other.extension_id.toLowerCase() !== row.extension_id.toLowerCase()
      || other.version !== row.version || other.artifact_sha256 !== row.artifact_sha256;
  })) return null;
  // The current D1 builder publishes the same members in both sections.
  // A larger history needs an explicit count from its publication manifest.
  const declaredHistoryCount = (inventory.publication as { history_count?: unknown } | undefined)?.history_count;
  if (history.length !== (declaredHistoryCount === undefined ? inventory.items.length : declaredHistoryCount)) return null;
  return { inventory, history };
}

// Compatibility mirror used outside the Worker. Bound the response while
// reading so an oversized or incomplete snapshot cannot become a public page.
async function readSnapshot(): Promise<Catalog | null> {
  const url = process.env.PUBLIC_REGISTRY_SNAPSHOT_URL
    || 'https://raw.githubusercontent.com/preethamak/IDE_Scanner_web/main/public/registry-snapshot.json';
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_SNAPSHOT_BYTES) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    const snapshot = JSON.parse(text + decoder.decode());
    if (snapshot.schema_version !== 1) return null;
    return validatePublicCatalog(snapshot.inventory, snapshot.history);
  } finally { reader.releaseLock(); }
}

async function readActiveCatalog(): Promise<Catalog | null> {
  const db = registryDb();
  if (!db) return null;
  try {
    // One statement reads both sections against the same active publication.
    const result = await db.prepare(`SELECT s.publication_id, c.section, c.chunk_index, c.payload
      FROM registry_publication_state s JOIN registry_section_chunks_v2 c ON c.publication_id=s.publication_id
      WHERE s.state_key='active' AND c.section IN ('inventory','history')
      ORDER BY c.section,c.chunk_index LIMIT ?`).bind(MAX_CHUNKS + 1).all<Chunk>();
    if ('success' in result && result.success === false) return null;
    const chunks = result.results;
    if (!chunks?.length || chunks.length > MAX_CHUNKS || new Set(chunks.map(c => c.publication_id)).size !== 1) return null;
    const parse = (section: string): unknown => {
      const parts = chunks.filter(c => c.section === section);
      if (!parts.length || parts.some((part, index) => part.chunk_index !== index || typeof part.payload !== 'string')) return null;
      return JSON.parse(parts.map(part => part.payload).join(''));
    };
    return validatePublicCatalog(parse('inventory') as PublicInventory, parse('history') as PublicInventoryItem[]);
  } catch { return null; }
}

export const loadPublicCatalog = cache(async () => {
  let catalog = await readActiveCatalog();
  if (!catalog) {
    try {
      const assets = registryAssets();
      if (assets) {
        const snapshot = await registryIndex(assets);
        catalog = validatePublicCatalog(snapshot?.inventory || null, snapshot?.history || null);
      } else catalog = await readSnapshot();
    } catch { return null; }
  }
  if (!catalog) return null;
  // Notices are read for the full selected publication before filtering or counts.
  const byId = new Map([...catalog.inventory.items, ...catalog.history].map(row => [row.scan_id, row]));
  const assessed = await attachPublicAssessments([...byId.values()]);
  const notices = new Map(assessed.map(row => [row.scan_id, row]));
  const project = (rows: PublicInventoryItem[]) => rows.map(row => ({ ...row,
    report_notice: notices.get(row.scan_id)?.report_notice,
    report_notice_availability: notices.get(row.scan_id)?.report_notice_availability,
    assessment_current: notices.get(row.scan_id)?.assessment_current === true,
  }));
  const items = project(catalog.inventory.items);
  return { inventory: { ...catalog.inventory, items, assessmentAvailability: assessmentTotalsAvailable(items) ? "available" as const : "unavailable" as const,
    totals: { ...catalog.inventory.totals, ...currentAssessmentTotals(items) } }, history: project(catalog.history) };
});
