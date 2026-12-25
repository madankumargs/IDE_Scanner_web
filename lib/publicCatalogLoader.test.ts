import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicInventory, PublicInventoryItem } from './productData';

const mocks = vi.hoisted(() => ({ db: vi.fn(), assets: vi.fn(), index: vi.fn(), assessments: vi.fn() }));
vi.mock('./cloudflareRegistry', () => ({ registryDb: mocks.db }));
vi.mock('./registryAssets', () => ({ registryAssets: mocks.assets, registryIndex: mocks.index }));
vi.mock('./publicAssessmentNotices', () => ({ attachPublicAssessments: mocks.assessments }));

import { loadPublicCatalog, validatePublicCatalog } from './publicCatalogLoader';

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
  mocks.db.mockReset().mockReturnValue(null);
  mocks.assets.mockReset().mockReturnValue({});
  mocks.index.mockReset().mockResolvedValue(null);
  mocks.assessments.mockReset().mockImplementation(async (items: PublicInventoryItem[]) =>
    items.map(item => ({ ...item, assessment_current: item.scan_id !== 'scan-244', report_notice_availability: 'available' })));
});

describe('complete public catalog', () => {
  it('rejects missing rows, duplicate IDs, mismatched identities and unattested data', () => {
    expect(validatePublicCatalog(inventory, rows.slice(0, 244))).toBeNull();
    expect(validatePublicCatalog({ ...inventory, items: rows.slice(0, 244) }, rows)).toBeNull();
    expect(validatePublicCatalog(inventory, [...rows.slice(0, 244), rows[0]])).toBeNull();
    expect(validatePublicCatalog(inventory, rows.map((r, i) => i === 244 ? { ...r, version: '2.0.0' } : r))).toBeNull();
    expect(validatePublicCatalog({ ...inventory, publication: undefined }, rows)).toBeNull();
  });

  it('projects notices across the entire catalog while retaining historical decisions', async () => {
    mocks.index.mockResolvedValue({ inventory, history: rows });
    const catalog = await loadPublicCatalog();
    expect(catalog?.inventory.items).toHaveLength(245);
    expect(catalog?.inventory.items[244]).toMatchObject({ decision: 'review', assessment_current: false });
    expect(mocks.assessments.mock.calls[0][0]).toHaveLength(245);
    expect(catalog?.inventory.items.filter(r => r.assessment_current && r.decision === 'review')).toHaveLength(244);
  });

  it('rejects a missing D1 chunk and uses only a complete fallback', async () => {
    mocks.db.mockReturnValue({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [
      { publication_id: 'p', section: 'inventory', chunk_index: 0, payload: JSON.stringify(inventory) },
      { publication_id: 'p', section: 'history', chunk_index: 1, payload: JSON.stringify(rows) },
    ] }) }) }) });
    expect(await loadPublicCatalog()).toBeNull();
    mocks.index.mockResolvedValue({ inventory, history: rows });
    expect((await loadPublicCatalog())?.history).toHaveLength(245);
  });
});
