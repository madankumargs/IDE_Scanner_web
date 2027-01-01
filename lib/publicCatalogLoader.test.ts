import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicInventory, PublicInventoryItem } from './productData';

const mocks = vi.hoisted(() => ({ db: vi.fn(), assets: vi.fn(), index: vi.fn(), assessments: vi.fn() }));
vi.mock('./cloudflareRegistry', () => ({ registryDb: mocks.db }));
vi.mock('./registryAssets', () => ({ registryAssets: mocks.assets, registryIndex: mocks.index }));
vi.mock('./publicAssessmentNotices', () => ({ attachPublicAssessments: mocks.assessments }));

import { loadPublicCatalog } from './publicCatalogLoader';

const rows = Array.from({ length: 245 }, (_, i) => ({
  scan_id: 'scan-' + i, extension_id: 'publisher.ext' + i, version: '1.0.0',
  display_name: 'Extension ' + i, publisher: 'publisher', decision: 'review', severity: 'HIGH',
  decision_reason: 'Historical evidence', scanned_at: '2026-01-01T00:00:00Z', artifact_sha256: 'a'.repeat(64),
} as PublicInventoryItem));
const inventory = {
  items: rows, totals: { releases: 245 },
  publication: { accuracy_gate_corpus_id: 'test', accuracy_gate_corpus_version: '1', accuracy_gate_sha256: 'a'.repeat(64) },
} as PublicInventory;

beforeEach(() => {
  vi.stubEnv('PUBLIC_CATALOG_INDEX_ENABLED', '1');
  mocks.db.mockReset().mockReturnValue(null);
  mocks.assets.mockReset().mockReturnValue({});
  mocks.index.mockReset().mockResolvedValue(null);
  mocks.assessments.mockReset().mockImplementation(async (items: PublicInventoryItem[]) =>
    items.map(item => ({ ...item, assessment_current: item.scan_id !== 'scan-244', report_notice_availability: 'available' })));
});
afterEach(() => vi.unstubAllEnvs());

vi.mock('./cloudflarePrivate', () => ({ privateDb: () => ({
  prepare: () => ({ all: async () => ({ results: [] }) }),
}) }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));

function database(count = 245, changed = false) {
  let reads = 0;
  const queries: unknown[][] = [];
  mocks.db.mockReturnValue({ prepare: (sql: string) => ({
    first: async () => ({ publication_id: changed && reads++ ? 'new' : 'p', inventory_count: count,
      history_count: count, header: JSON.stringify({ totals: inventory.totals, publication: inventory.publication }) }),
    bind: (...args: unknown[]) => ({ all: async () => {
      queries.push(args);
      if (sql.includes('GROUP BY')) return { results: [] };
      if (sql.includes('count(*)')) return { results: [{ count }] };
      const offset = Number(args.at(-1));
      return { results: rows.slice(offset, offset + 24).map(row => ({ payload: JSON.stringify(row) })) };
    } }),
  }) });
  return queries;
}

describe('indexed public catalog', () => {
  it('loads only the final page and keeps historical decisions', async () => {
    const queries = database();
    const catalog = await loadPublicCatalog('inventory', { page: 11 });
    expect(catalog?.result.items).toHaveLength(5);
    expect(catalog?.result.items[4]).toMatchObject({ decision: 'review', assessment_current: false });
    expect(mocks.assessments.mock.calls[0][0]).toHaveLength(5);
    expect(queries.flat()).not.toContain('history');
  });
  it('rejects inconsistent or switched publications', async () => {
    database(244);
    expect(await loadPublicCatalog('inventory', {})).toBeNull();
    database(245, true);
    expect(await loadPublicCatalog('history', {})).toBeNull();
  });
  it('does not fall back to an unbounded asset', async () => {
    expect(await loadPublicCatalog('inventory', {})).toBeNull();
    expect(mocks.index).not.toHaveBeenCalled();
  });
});

describe('existing publication compatibility', () => {
  function legacyDb(manifest: 'missing' | 'absent' | 'invalid' = 'missing', brokenHistory = false) {
    const calls: string[] = [];
    mocks.db.mockReturnValue({ prepare: (sql: string) => {
      calls.push(sql);
      return {
        first: async () => {
          if (sql.includes('registry_catalog_manifest')) {
            if (manifest === 'missing') throw Error('no such table: registry_catalog_manifest');
            return manifest === 'absent' ? null : { publication_id: 'p', inventory_count: -1, history_count: 245 };
          }
          return { publication_id: 'p' };
        },
        bind: (_id: string, section: string) => ({ all: async () => ({ results: [
          { chunk_index: brokenHistory && section === 'history' ? 1 : 0,
            payload: JSON.stringify(section === 'inventory' ? inventory : rows) },
        ] }) }),
      };
    } });
    return calls;
  }
  it('reads the existing generation by default without touching the index or history', async () => {
    vi.stubEnv('PUBLIC_CATALOG_INDEX_ENABLED', '');
    const calls = legacyDb();
    const result = await loadPublicCatalog('inventory', { filter: 'ext244' });
    expect(result?.result.matches).toBe(1);
    expect(mocks.assessments.mock.calls[0][0]).toHaveLength(1);
    expect(calls.join(' ')).not.toContain('registry_catalog_manifest');
  });
  it.each(['missing', 'absent'] as const)('falls back when the opted-in index is %s', async mode => {
    legacyDb(mode);
    expect((await loadPublicCatalog('history', { page: 11 }))?.result.items).toHaveLength(5);
  });
  it('fails closed on a malformed present manifest or missing history chunk', async () => {
    legacyDb('invalid');
    expect(await loadPublicCatalog('inventory', {})).toBeNull();
    legacyDb('missing', true);
    expect(await loadPublicCatalog('history', {})).toBeNull();
  });
});
