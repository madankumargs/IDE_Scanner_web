import snapshot from "./marketplaceRemovals.snapshot.json";

export const removalSource = "https://github.com/microsoft/vsmarketplace/blob/main/RemovedPackages.md";
const entries = snapshot.entries
  .map(([id, date, reason]) => ({ id, date, reason }))
  .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id) || a.reason.localeCompare(b.reason));

export const removalReasons = [...new Set(entries.map(({ reason }) => reason.toLowerCase()))].sort();
export const removalSnapshotThrough = entries[0]?.date;

const pageSize = 40;

export function listMarketplaceRemovals(query: string, reason: string, requestedPage: number) {
  const q = query.trim().toLowerCase();
  const r = reason.trim().toLowerCase();
  const matching = entries.filter((item) => (!q || item.id.includes(q)) && (!r || item.reason.toLowerCase() === r));
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pages, Math.max(1, requestedPage)) : 1;
  return { entries: matching.slice((page - 1) * pageSize, page * pageSize), total: matching.length, pages, page };
}
