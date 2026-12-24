# Dual-registry catalog discovery rehearsal

The production candidate manifest uses the legacy global `publisher.extension` identity and cannot distinguish different bytes from the same ID on different registries. The initial candidate backfill discovers Marketplace ranking and known Open VSX products, but does not discover a broad ranked Open VSX population. This independent script rehearses discovery from both providers **without changing the canonical report, queue, publication, or database identity**.

## Provider metadata sources

- Marketplace uses the VS Code target filter and the existing popularity sort (sortBy 4, descending). Each request is limited to 100 IDs with a numeric page number. Request only version metadata, exclude non-validated versions and ask for latest versions (flags 545), rather than downloading assets or returning full version history. See [Microsoft ExtensionQueryFlags](https://learn.microsoft.com/en-us/javascript/api/azure-devops-extension-api/extensionqueryflags).
- Open VSX uses `GET /api/-/search?size=100&offset=0&sortBy=downloadCount&sortOrder=desc&includeAllVersions=false` and increments its own offset by 100. The documented response includes entries, reported total and offset; use the requested offset for pagination and record the returned offset diagnostically because a registry may merge configured upstream results. The server allows up to 1,000 entries per call, with an Elasticsearch default deepest result window of 10,000. We intentionally use 100/page and a maximum of 100 pages per provider. See official [RegistryAPI](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/RegistryAPI.java#L881), [SearchResultJson](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/json/SearchResultJson.java), [SortBy](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/search/SortBy.java) and [ElasticSearchService](https://github.com/eclipse-openvsx/openvsx/blob/main/server/src/main/java/org/eclipse/openvsx/search/ElasticSearchService.java).
- Both sources use fixed page budgets, peak concurrency three, up to three transient attempts, 30s request timeout, and bounded Retry-After handling. Provider phases are sequential. A short/terminal page stops subsequent waves. Repeated pages and contradictory short windows prevent a successful planning target; permanent errors and malformed responses fail closed. This is a ranked sample over time, not a proof of exhaustive registry coverage.

## Identity and accounting

Each metadata entry is keyed by `registry:lower(publisher.extension)`. It records the provider's first rank, all observed version strings, any Marketplace platform hints, and duplicates/conflicts, without claiming platform-specific artifact identity. Same source, same case-insensitive ID and same version deduplicates. Conflicting versions within a page or across repeated ranking pages, or unresolved/nonconcrete versions, are not selectable.

A normalized ID found in both providers is an **observed cross-provider collision** even if version strings match. Preserve both source records and exclude the collision from the distinct target selection. Never compare package bytes by matching name/version, collapse them, or send these records to the current queue. Absence of a collision in the ranked sample is not proof no second provider has the ID elsewhere in its catalog.

The manifest schema is `guardrails.dual-registry-discovery.v1`, deliberately rejected by existing queue manifest readers. It explicitly sets `queue_compatible:false` and `artifact_verified:false`. Summary counts distinguish provider-qualified identities, normalized distinct IDs, observed collision groups, selected distinct metadata candidates, per-provider coverage minimums and shortages. Provider minima are configurable; the default 10k target reserves at least 8k Marketplace and 1k Open VSX IDs, fills remaining positions without comparing raw popularity metrics, and orders the cohort proportionally to its provider counts while preserving rank within each provider. A Marketplace-only 10k sample is not dual-source target success.

## Run only by explicit operator choice

Offline fixture rehearsal (no network transport):
```sh
node scripts/plan-dual-registry-discovery.mjs \
  --fixture fixtures/search-pages.json \
  --target-distinct 4 --min-marketplace 2 --min-openvsx 2 \
  --out dual-fixture-plan.json
```

Fixture JSON has arrays named `marketplace` and `openvsx` containing raw provider response pages in request order. A minimal Marketplace page has `{"results":[{"extensions":[{"publisher":{"publisherName":"pub"},"extensionName":"name","versions":[{"version":"1.0.0"}]}]}]}`; a minimal Open VSX page has `{"offset":0,"totalSize":1,"extensions":[{"namespace":"other","name":"name","version":"1.0.0"}]}`. The fixture size and page counts are bounded. Missing fixture pages fail instead of using real network access.

Explicit live metadata rehearsal (do not confuse with scanning or run it as a scheduled bulk writer):
```sh
node scripts/plan-dual-registry-discovery.mjs \
  --live-metadata --marketplace-pages 100 --openvsx-pages 30 \
  --target-distinct 10000 --min-marketplace 8000 --min-openvsx 1000 \
  --out dual-discovery-plan.json
```

The script defaults to three pages from each provider when page limits are omitted; the live mode requires an explicit flag and writes only a new local output file, never overwriting an existing file. It emits a digest and coverage summary. An insufficient target writes its diagnostic plan but exits code 2; provider failures produce no claim of a successful plan. No D1, scan queue, artifact download, report validation, or public release activation occurs.

## Readiness and next stages

Synthetic rehearsal tests cover 11,200 provider-qualified identities, 10,700 normalized IDs, 500 observed collision groups and a selected 10,000 distinct IDs (8,500 Marketplace and 1,500 Open VSX). This is fixture evidence of the selection algorithm only; actual registry counts, overlap and coverage must be measured in a controlled metadata-only run.

Before any real dual-provider scanning, resolve exact provider, normalized identity, selected version/platform and downloaded artifact SHA through the trusted scanner acquisition path. Provider-qualified immutable storage/queue/publication identity, access routing and existing accuracy/completeness gates must be ready; no existing exact historical report should be superseded or relabeled by collision handling. Same-source same-version package bytes can change, so metadata sorting, a plan digest and a report timestamp are not substitutes for verified artifact evidence (see the incremental observation rehearsal).
