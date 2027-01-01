import { describe, expect, it } from 'vitest';
import { catalogHref, catalogQuery, parseCatalogControls } from './publicCatalogNavigation';
import { filterSortPage } from './publicCatalogQuery';

describe('catalog URL navigation', () => {
  it('restores shared view, controls and page without losing discovery query', () => {
    const controls = parseCatalogControls({ filter: 'publisher.ext244', outcome: 'review', severity: 'high', sort: 'name' });
    const href = catalogHref(new URLSearchParams({ view: 'history', q: 'extension', page: '9' }), controls, 11);
    const params = new URL(href, 'https://example.test').searchParams;
    expect(params.get('view')).toBe('history');
    expect(params.get('q')).toBe('extension');
    expect(params.get('page')).toBe('11');
    expect(parseCatalogControls(Object.fromEntries(params))).toEqual(controls);
    expect(catalogQuery(controls, params.get('page')!).page).toBe(11);
    expect(catalogHref(params, controls)).not.toContain('page=');
  });
  it('normalizes invalid controls and pages', () => {
    const controls = parseCatalogControls({ filter: '  x  ', outcome: 'bad', severity: 'bad', sort: 'bad' });
    expect(controls).toEqual({ query: 'x', outcome: 'all', severity: 'all', sort: 'recent' });
    for (const page of ['-1', '0', '2x', 'Infinity', '999999999999999999999']) expect(catalogQuery(controls, page).page).toBe(1);
  });
  it('counts full matches and reaches row 245 before pagination', () => {
    const rows = Array.from({ length: 245 }, (_, i) => ({
      extension_id: 'p.ext' + String(i).padStart(3, '0'), version: '1', display_name: 'Extension ' + i,
      publisher: 'p', decision: i === 244 ? 'block' : 'allow', severity: 'HIGH', scanned_at: '2026-01-01',
    }));
    expect(filterSortPage(rows, { filter: 'p.ext244' }).items[0]?.extension_id).toBe('p.ext244');
    expect(filterSortPage(rows, { outcome: 'block' })).toMatchObject({ matches: 1, pages: 1, total: 245 });
    expect(filterSortPage(rows, { page: 11 })).toMatchObject({ page: 11, pages: 11, matches: 245 });
    expect(filterSortPage(rows, { page: 11 }).items).toHaveLength(5);
  });
  it('handles a 10,000-row publication with stable boundary pages', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({
      extension_id: 'p.ext' + String(i).padStart(5, '0'), version: '1', display_name: 'Extension ' + i,
      publisher: 'p', decision: i % 2 ? 'review' : 'allow', severity: 'HIGH', scanned_at: '2026-01-01',
    }));
    const first = filterSortPage(rows, { outcome: 'review', sort: 'severity', page: 1 });
    const last = filterSortPage([...rows].reverse(), { outcome: 'review', sort: 'severity', page: 209 });
    expect(first).toMatchObject({ matches: 5000, pages: 209 });
    expect(last.items).toHaveLength(8);
    expect(new Set([...first.items, ...last.items].map(r => r.extension_id)).size).toBe(32);
  });
});
