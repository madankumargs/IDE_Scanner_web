import 'server-only';
import { cache } from 'react';
import { registryDb } from '@/lib/cloudflareRegistry';
import { privateDb } from '@/lib/cloudflarePrivate';
import { hasAccuracyGateAttestation } from '@/lib/publicationHealth';
import { attachPublicAssessments } from '@/lib/publicAssessmentNotices';
import { publishedReportCorrections } from '@/lib/publishedReportCorrections';
import { catalogStatements } from '@/lib/publicCatalogSql';
import { loadLegacyCatalog } from '@/lib/publicCatalogLegacy';
import type { CatalogParams } from '@/lib/publicCatalogQuery';
import type { PublicInventory, PublicInventoryItem } from '@/lib/productData';

type Header = Omit<PublicInventory, 'items'>;
type Notice = { scan_id: string; extension_id: string; version: string; artifact_sha256: string; state: string };
type Manifest = { publication_id: string; inventory_count: number; history_count: number; header: string };
type Adjustment = { decision: string; public_outcome: string; status: number; count: number };
type Statement = { sql: string; args: (string | number)[] };

const readNotices = cache(async (): Promise<Notice[] | null> => {
  try {
    const result = await privateDb().prepare(`SELECT scan_id,extension_id,version,artifact_sha256,state
      FROM app_report_notices LIMIT 4097`).all<Notice>();
    if (result.success === false || result.results.length > 4096) return null;
    const notices = new Map(result.results.map(row => [row.scan_id, row]));
    for (const correction of publishedReportCorrections()) notices.set(correction.scan_id, correction);
    return [...notices.values()].map(({ scan_id, extension_id, version, artifact_sha256, state }) =>
      ({ scan_id, extension_id, version, artifact_sha256, state }));
  } catch { return null; }
});

const manifestSql = `SELECT m.publication_id,m.inventory_count,m.history_count,m.header
  FROM registry_publication_state s JOIN registry_catalog_manifest m ON m.publication_id=s.publication_id
  WHERE s.state_key='active'`;

export async function loadPublicCatalog(view: 'inventory' | 'history', params: CatalogParams, discoveryIds: readonly string[] = []) {
  const db = registryDb();
  if (!db) {
    // The browser harness explicitly supplies a local fixture. Production never
    // downloads the full mirror as a search fallback.
    if (process.env.PLAYWRIGHT_TEST_FIXTURES === '1') {
      const { loadFixtureCatalog } = await import('./publicCatalogFixture');
      return loadFixtureCatalog(view, params, discoveryIds);
    }
    return null;
  }
  try {
    const legacy = async () => loadLegacyCatalog(view, params, await readNotices(), discoveryIds);
    // Reader cutover is an explicit operator decision after hosted budget and
    // generation verification. Existing publications remain readable.
    if (process.env.PUBLIC_CATALOG_INDEX_ENABLED !== '1') return await legacy();
    let manifest: Manifest | null;
    try {
      manifest = await db.prepare(manifestSql).first<Manifest>();
    } catch (error) {
      if (/no such table: (?:main\.)?registry_catalog_manifest\b/i.test(String(error))) return await legacy();
      throw error;
    }
    if (!manifest) return await legacy();
    if (!Number.isSafeInteger(manifest.inventory_count) || manifest.inventory_count < 0
      || !Number.isSafeInteger(manifest.history_count) || manifest.history_count < manifest.inventory_count) return null;
    const header = JSON.parse(manifest.header) as Header;
    if (!hasAccuracyGateAttestation(header.publication) || header.totals?.releases !== manifest.inventory_count) return null;
    const notices = await readNotices();
    if (!notices && params.outcome && params.outcome !== 'all') return null;
    const statements = catalogStatements(manifest.publication_id, view, params, JSON.stringify(notices || []));
    const run = async <T>(statement: Statement) => {
      const result = await db.prepare(statement.sql).bind(...statement.args).all<T>();
      if ('success' in result && result.success === false) throw Error('Catalog query failed');
      return result.results;
    };
    const [counts, adjustments] = await Promise.all([
      run<{ count: number }>(statements.count),
      notices ? run<Adjustment>(statements.adjustments) : Promise.resolve([] as Adjustment[]),
    ]);
    const matches = counts[0]?.count;
    const total = view === 'inventory' ? manifest.inventory_count : manifest.history_count;
    if (!Number.isSafeInteger(matches) || matches < 0 || matches > total) return null;
    const pages = Math.max(1, Math.ceil(matches / 24));
    const page = Math.min(pages, Math.max(1, Math.floor(params.page || 1)));
    const rows = await run<{ payload: string }>(statements.page((page - 1) * 24));
    if (rows.length !== Math.min(24, Math.max(0, matches - (page - 1) * 24))) return null;
    // Cleanup may remove an old generation after a pointer change.
    const candidates = discoveryIds.length && discoveryIds.length <= 8 ? await run<{ payload: string }>({
      sql: `SELECT r.payload FROM registry_catalog_rows r JOIN (
        SELECT scan_id, row_number() OVER (PARTITION BY extension_key ORDER BY scanned_at DESC, version, scan_id) AS position
        FROM registry_catalog_rows WHERE publication_id = ? AND view = 'inventory'
          AND extension_key IN (SELECT value FROM json_each(?)) AND public_outcome <> 'incomplete'
      ) chosen ON chosen.scan_id = r.scan_id AND chosen.position = 1
      WHERE r.publication_id = ? AND r.view = 'inventory'`,
      args: [manifest.publication_id, JSON.stringify(discoveryIds.map(id => id.toLowerCase())), manifest.publication_id],
    }) : [];
    const current = await db.prepare(manifestSql).first<Manifest>();
    if (current?.publication_id !== manifest.publication_id) return null;
    const items = rows.map(row => JSON.parse(row.payload) as PublicInventoryItem);
    const assessed = await attachPublicAssessments(items);
    const totals = { ...header.totals };
    let available = Boolean(notices) && assessed.every(item => item.report_notice_availability === "available");
    for (const adjustment of adjustments) {
      if (adjustment.status === -1) available = false;
      if (adjustment.status === 1) continue;
      const n = adjustment.count;
      if (adjustment.public_outcome !== 'incomplete') totals.complete -= n;
      if (adjustment.decision === 'allow') totals.allowed -= n;
      if (adjustment.public_outcome === 'expected_capability') totals.expected -= n;
      if (adjustment.public_outcome === 'investigate') totals.investigate -= n;
      if (adjustment.decision === 'review') totals.review -= n;
      if (adjustment.decision === 'block') totals.blocked -= n;
    }
    return { inventory: { ...header, items: assessed, totals, assessmentAvailability: available ? 'available' as const : 'unavailable' as const },
      historyCount: manifest.history_count, discoveryCandidates: candidates.map(row => JSON.parse(row.payload) as PublicInventoryItem),
      result: { items: assessed, matches, total, pages, page } };
  } catch { return null; }
}
