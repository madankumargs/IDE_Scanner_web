/**
 * Broad public discovery uses one candidate per canonical extension ID; the
 * active-publication refresh remains an exact release-member operation.
 */
export function extensionKey(candidate) {
  return candidate.extensionId.toLowerCase();
}

function compareCandidates(left, right) {
  return left.rank - right.rank ||
    `${left.extensionId}@${left.version}`.localeCompare(`${right.extensionId}@${right.version}`);
}

export function mergeRankedCandidates(catalog, marketplace = []) {
  const byExtension = new Map();
  for (const item of [...catalog].sort(compareCandidates)) {
    if (!byExtension.has(extensionKey(item))) byExtension.set(extensionKey(item), item);
  }
  for (const item of [...marketplace].sort(compareCandidates)) {
    const key = extensionKey(item);
    const existing = byExtension.get(key);
    if (!existing) {
      byExtension.set(key, item);
      continue;
    }
    // The storage identity currently omits provider. Do not switch an existing
    // Open VSX (or unknown-source) product to Marketplace merely because its
    // publisher/name collides. Only advance versions within a known provider.
    if (existing.source === "d1-catalog" && existing.registry === "vs-marketplace") {
      byExtension.set(key, { ...item, extensionId: existing.extensionId, rank: Math.min(existing.rank, item.rank) });
    } else if (existing.source === "d1-catalog") {
      // Retain established source and release while using the popularity signal.
      byExtension.set(key, { ...existing, rank: Math.min(existing.rank, item.rank) });
    }
  }
  return [...byExtension.values()].sort(compareCandidates);
}

export function selectCandidateWindow(candidates, offset, count) {
  const selected = candidates.slice(offset, offset + count);
  if (selected.length !== count) {
    throw new Error(
      `Requested ${count} catalog candidates at offset ${offset}, but only ${selected.length} are available. Increase Marketplace page coverage or reduce the batch; no jobs were written.`,
    );
  }
  return selected;
}

/** Limit requests in flight during discovery; retry transient failures only. */
export async function fetchMarketplacePages(count, getPage, {
  concurrency = 4,
  sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  maxAttempts = 3,
} = {}) {
  const pages = [];
  for (let first = 1; first <= count; first += concurrency) {
    const group = await Promise.all(Array.from(
      { length: Math.min(concurrency, count - first + 1) },
      async (_, index) => {
        const page = first + index;
        for (let attempt = 1; ; attempt++) {
          try {
            return await getPage(page);
          } catch (error) {
            const status = error?.status;
            const retryable = status === undefined
              || [408, 425, 429, 500, 502, 503, 504].includes(status);
            if (!retryable || attempt >= maxAttempts) throw error;
            const retryAfterMs = Number(error?.retryAfterMs);
            await sleep(Number.isFinite(retryAfterMs)
              ? Math.min(30_000, Math.max(0, retryAfterMs))
              : 1000 * attempt);
          }
        }
      },
    ));
    pages.push(...group.flat());
  }
  return pages;
}
