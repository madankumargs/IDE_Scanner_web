import 'server-only';
import { attachPublicAssessments } from './publicAssessmentNotices';
import { projectPublicAssessment, currentAssessmentTotals } from './publicAssessment';
import { filterSortPage, type CatalogParams } from './publicCatalogQuery';
import { hasAccuracyGateAttestation } from './publicationHealth';
import type { PublicInventory, PublicInventoryItem } from './productData';

// Only the explicit loopback Playwright harness uses this in-process fixture.
// Production has no snapshot-download fallback.
let fixture: Promise<{ inventory: PublicInventory; history: PublicInventoryItem[] } | null> | undefined;
async function readFixture() {
  const url = new URL(process.env.PUBLIC_REGISTRY_SNAPSHOT_URL || '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const snapshot = await response.json();
  if (snapshot.schema_version !== 1 || !hasAccuracyGateAttestation(snapshot.inventory?.publication)
    || !Array.isArray(snapshot.inventory?.items) || !Array.isArray(snapshot.history)
    || snapshot.inventory.items.length !== snapshot.inventory.totals?.releases
    || snapshot.history.length !== (snapshot.inventory.publication?.history_count ?? snapshot.inventory.items.length)) return null;
  return snapshot as { inventory: PublicInventory; history: PublicInventoryItem[] };
}

export async function loadFixtureCatalog(view: 'inventory' | 'history', params: CatalogParams, discoveryIds: readonly string[] = []) {
  fixture ??= readFixture().catch(() => null);
  const data = await fixture;
  if (!data) return null;
  // The fixture has the checked-in corrections and no private notice store.
  const project = (rows: PublicInventoryItem[]) => rows.map(row => projectPublicAssessment(row));
  const inventoryItems = project(data.inventory.items);
  const result = filterSortPage(view === 'inventory' ? inventoryItems : project(data.history), params);
  const items = await attachPublicAssessments(result.items);
  const discoveryCandidates = discoveryIds.flatMap(id => {
    const row = data.inventory.items.filter(item => item.extension_id.toLowerCase() === id.toLowerCase()
      && item.public_outcome !== 'incomplete').sort((a, b) => b.scanned_at.localeCompare(a.scanned_at))[0];
    return row ? [row] : [];
  });
  return { inventory: { ...data.inventory, items, assessmentAvailability: 'unavailable' as const,
    totals: { ...data.inventory.totals, ...currentAssessmentTotals(inventoryItems) } },
    historyCount: data.history.length, discoveryCandidates, result: { ...result, items } };
}
