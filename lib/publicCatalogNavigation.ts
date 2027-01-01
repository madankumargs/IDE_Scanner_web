import type { CatalogParams } from './publicCatalogQuery';

export const catalogOutcomes = ['all','allow','review','block','incomplete'] as const;
export const catalogSeverities = ['all','critical','high','medium','low','info'] as const;
export const catalogSorts = ['recent','severity','name'] as const;
export type CatalogControls = { query: string; outcome: typeof catalogOutcomes[number]; severity: typeof catalogSeverities[number]; sort: typeof catalogSorts[number] };

export function parseCatalogControls(params: { filter?: string; outcome?: string; severity?: string; sort?: string }): CatalogControls {
  return { query: (typeof params.filter === 'string' ? params.filter : '').trim().slice(0, 200),
    outcome: catalogOutcomes.find(x => x === params.outcome) || 'all',
    severity: catalogSeverities.find(x => x === params.severity) || 'all',
    sort: catalogSorts.find(x => x === params.sort) || 'recent' };
}

export function catalogHref(base: URLSearchParams, controls: CatalogControls, page = 1): string {
  const params = new URLSearchParams(base);
  for (const key of ['filter','outcome','severity','sort','page','retry']) params.delete(key);
  if (controls.query.trim()) params.set('filter', controls.query.trim().slice(0, 200));
  if (controls.outcome !== 'all') params.set('outcome', controls.outcome);
  if (controls.severity !== 'all') params.set('severity', controls.severity);
  if (controls.sort !== 'recent') params.set('sort', controls.sort);
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return `/registry${query ? `?${query}` : ''}`;
}

export function catalogQuery(controls: CatalogControls, rawPage?: string): CatalogParams {
  const page = typeof rawPage === 'string' && /^\d+$/.test(rawPage) ? Number(rawPage) : 1;
  return { filter: controls.query, outcome: controls.outcome, severity: controls.severity, sort: controls.sort,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}
