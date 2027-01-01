import 'server-only';
import { unstable_cache } from 'next/cache';
import { registryDb } from './cloudflareRegistry';
import { hasAccuracyGateAttestation } from './publicationHealth';
import { attachPublicAssessments } from './publicAssessmentNotices';
import { projectPublicAssessment, currentAssessmentTotals, type PublicReportNotice } from './publicAssessment';
import { filterSortPage, type CatalogParams } from './publicCatalogQuery';
import type { PublicInventory, PublicInventoryItem } from './productData';

type Notice = Pick<PublicReportNotice, 'scan_id' | 'extension_id' | 'version' | 'artifact_sha256' | 'state'>;
const activeSql = "SELECT publication_id FROM registry_publication_state WHERE state_key='active'";

// Compatibility for publications created before the optional index. Cache by
// immutable generation and read only the requested section.
const readSection = unstable_cache(async (generation: string, section: 'inventory' | 'history') => {
  const db = registryDb();
  if (!db) return null;
  try {
    const result = await db.prepare(`SELECT chunk_index,payload FROM registry_section_chunks_v2
      WHERE publication_id=? AND section=? ORDER BY chunk_index LIMIT 257`)
      .bind(generation, section).all<{ chunk_index: number; payload: string }>();
    const chunks = result.results;
    if (('success' in result && result.success === false) || !chunks.length || chunks.length > 256
      || chunks.some((c, i) => c.chunk_index !== i || typeof c.payload !== 'string')
      || chunks.reduce((n, c) => n + c.payload.length, 0) > 48_000_000) return null;
    return JSON.parse(chunks.map(c => c.payload).join('')) as unknown;
  } catch { return null; }
}, ['public-catalog-legacy-section-v1'], { revalidate: 300 });

function validRows(rows: unknown): rows is PublicInventoryItem[] {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  return rows.every(row => {
    if (!row || typeof row.scan_id !== 'string' || !row.scan_id || ids.has(row.scan_id)
      || !['extension_id','version','display_name','publisher','severity','scanned_at','decision_reason']
        .every(key => typeof row[key] === 'string')
      || !['allow','review','block','incomplete'].includes(row.decision)) return false;
    ids.add(row.scan_id);
    return true;
  });
}

export async function loadLegacyCatalog(view: 'inventory' | 'history', params: CatalogParams,
  notices: Notice[] | null, discoveryIds: readonly string[]) {
  const db = registryDb();
  if (!db) return null;
  try {
    const active = await db.prepare(activeSql).first<{ publication_id: string }>();
    if (!active?.publication_id) return null;
    const inventory = await readSection(active.publication_id, 'inventory') as PublicInventory | null;
    if (!inventory || !hasAccuracyGateAttestation(inventory.publication) || !validRows(inventory.items)
      || inventory.totals?.releases !== inventory.items.length) return null;
    let source = inventory.items;
    let historyCount = Number((inventory.publication as { history_count?: unknown })?.history_count ?? source.length);
    if (!Number.isSafeInteger(historyCount) || historyCount < source.length) return null;
    if (view === 'history') {
      const history = await readSection(active.publication_id, 'history');
      if (!validRows(history) || history.length !== historyCount) return null;
      const byId = new Map(history.map(row => [row.scan_id, row]));
      if (inventory.items.some(row => {
        const other = byId.get(row.scan_id);
        return !other || other.extension_id.toLowerCase() !== row.extension_id.toLowerCase()
          || other.version !== row.version || other.artifact_sha256 !== row.artifact_sha256
          || other.registry !== row.registry;
      })) return null;
      source = history;
      historyCount = history.length;
    }
    const noticeMap = new Map((notices || []).map(n => [n.scan_id, {
      ...n, public_note: '', revision: 0, updated_at: '',
    }]));
    const project = (row: PublicInventoryItem) => projectPublicAssessment(row, noticeMap.get(row.scan_id), notices !== null);
    const inventoryRows = inventory.items.map(project);
    const result = filterSortPage(view === 'inventory' ? inventoryRows : source.map(project), params);
    const items = await attachPublicAssessments(result.items);
    const current = await db.prepare(activeSql).first<{ publication_id: string }>();
    if (current?.publication_id !== active.publication_id) return null;
    const discoveryCandidates = discoveryIds.flatMap(id => {
      const row = inventory.items.filter(r => r.extension_id.toLowerCase() === id.toLowerCase()
        && r.public_outcome !== 'incomplete').sort((a,b) => b.scanned_at.localeCompare(a.scanned_at))[0];
      return row ? [row] : [];
    });
    return { inventory: { ...inventory, items, totals: { ...inventory.totals, ...currentAssessmentTotals(inventoryRows) },
      assessmentAvailability: notices && inventoryRows.every(r => r.report_notice_availability === 'available')
        && items.every(r => r.report_notice_availability === 'available') ? 'available' as const : 'unavailable' as const },
      historyCount, discoveryCandidates, result: { ...result, items } };
  } catch { return null; }
}
