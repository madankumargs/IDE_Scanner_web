/**
 * Opt-in, provider-qualified catalog discovery rehearsal.
 *
 * Search metadata is not verified artifact evidence. This schema is
 * deliberately incompatible with the production candidate queue manifest.
 */
import { createHash } from "node:crypto";

export const DUAL_REGISTRY_SCHEMA = "guardrails.dual-registry-discovery.v1";
export const DISCOVERY_PAGE_SIZE = 100;
export const MAX_PAGES_PER_PROVIDER = 100;
const CONCURRENCY = 3;
const RETRIES = 3;
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);
const PROVIDERS = ["vs-marketplace", "openvsx"];
const PUBLISHER = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,127}$/;

const string = value => typeof value === "string" ? value.trim() : "";
const compare = (left, right) => left.first_rank - right.first_rank || left.provider_key.localeCompare(right.provider_key);
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

function intInRange(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

async function metadataJson(fetcher, input, init, sleep) {
  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    let response;
    try {
      response = await fetcher(input, { ...init, signal: AbortSignal.timeout(30_000), cache: "no-store" });
    } catch (error) {
      lastError = error;
      if (attempt === RETRIES) throw error;
      await sleep(1000 * attempt);
      continue;
    }
    if (response.ok) {
      // A malformed JSON/response shape is not a transient success and must
      // not count as an empty page or contribute to a ready plan.
      return response.json();
    }
    const error = new Error(`Registry metadata request failed (HTTP ${response.status}).`);
    lastError = error;
    if (!RETRYABLE.has(response.status) || attempt === RETRIES) throw error;
    const retryAfter = response.headers?.get("retry-after");
    const wait = typeof retryAfter === "string"
      ? /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now())
      : 1000 * attempt;
    if (!Number.isFinite(wait) || wait > 30_000) throw new Error("Registry retry-after exceeds the bounded rehearsal budget.");
    await sleep(wait);
  }
  throw lastError || new Error("Registry metadata request failed.");
}

function normalizeSearchEntry(provider, item, rank) {
  const publisher = string(provider === "openvsx" ? item?.namespace : item?.publisher?.publisherName);
  const name = string(provider === "openvsx" ? item?.name : item?.extensionName);
  if (!PUBLISHER.test(publisher) || !NAME.test(name)) return null;
  const id = `${publisher}.${name}`;
  const rawVersions = provider === "openvsx" ? [item?.version] : Array.isArray(item?.versions) ? item.versions.map(version => version?.version) : [];
  const versions = rawVersions.map(string);
  const reportedVersions = [...new Set(versions.filter(version => VERSION.test(version)))];
  const platformHints = provider === "vs-marketplace" && Array.isArray(item?.versions)
    ? [...new Set(item.versions.map(version => string(version?.targetPlatform)).filter(value => /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)))] : [];
  // Keep the identity even if the version is invalid. An unresolved identity
  // from one provider still collides with the same ID on the other provider.
  return {
    registry: provider,
    extension_id: id,
    provider_key: `${provider}:${id.toLowerCase()}`,
    normalized_id: id.toLowerCase(),
    reported_versions: reportedVersions,
    unresolved_version: !versions.length || versions.some(version => !VERSION.test(version)),
    platform_hints: platformHints,
    rank,
  };
}

async function marketplacePage(page, fetcher, sleep) {
  const json = await metadataJson(
    fetcher,
    "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1", "User-Agent": "GuardRails-catalog-discovery-rehearsal" },
      body: JSON.stringify({ filters: [{
        criteria: [{ filterType: 8, value: "Microsoft.VisualStudio.Code" }],
        pageNumber: page, pageSize: DISCOVERY_PAGE_SIZE, sortBy: 4, sortOrder: 2,
      }], flags: 545 }),
    },
    sleep,
  );
  const rows = json?.results?.[0]?.extensions;
  if (!Array.isArray(rows) || rows.length > DISCOVERY_PAGE_SIZE) {
    throw new Error(`Unexpected Marketplace metadata shape on page ${page}.`);
  }
  return { page, rows, reportedTotal: null, responseOffset: null };
}

async function openVsxPage(page, fetcher, sleep) {
  const offset = (page - 1) * DISCOVERY_PAGE_SIZE;
  const url = new URL("https://open-vsx.org/api/-/search");
  url.searchParams.set("size", String(DISCOVERY_PAGE_SIZE));
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("sortBy", "downloadCount");
  url.searchParams.set("sortOrder", "desc");
  url.searchParams.set("includeAllVersions", "false");
  const json = await metadataJson(fetcher, url, { method: "GET", headers: { Accept: "application/json" } }, sleep);
  if (!Array.isArray(json?.extensions) || json.extensions.length > DISCOVERY_PAGE_SIZE
    || !Number.isSafeInteger(json.totalSize) || json.totalSize < 0) {
    throw new Error(`Unexpected Open VSX metadata shape at offset ${offset}.`);
  }
  // API offset is recorded diagnostically, not used for cursor progression.
  // It can reflect results merged from more than one configured registry.
  const responseOffset = Number.isSafeInteger(json.offset) && json.offset >= 0 ? json.offset : null;
  return { page, rows: json.extensions, reportedTotal: json.totalSize, responseOffset };
}

async function discoverSource(provider, maxPages, fetcher, sleep) {
  const getPage = provider === "openvsx" ? openVsxPage : marketplacePage;
  const observations = [];
  const pages = [];
  const anomalies = [];
  let invalidIdentityCount = 0;
  let terminalPage = null;
  let termination = "requested-page-budget";
  const nonemptyFingerprints = new Set();
  // Sequential waves of three; provider phases themselves are sequential.
  for (let first = 1; first <= maxPages && terminalPage === null; first += CONCURRENCY) {
    const wave = await Promise.all(Array.from({ length: Math.min(CONCURRENCY, maxPages - first + 1) }, (_, index) =>
      getPage(first + index, fetcher, sleep),
    ));
    for (const page of wave) {
      const offset = (page.page - 1) * DISCOVERY_PAGE_SIZE;
      pages.push({ page: page.page, requested_offset: offset, returned_rows: page.rows.length, reported_total: page.reportedTotal, response_offset: page.responseOffset });
      if (terminalPage !== null && page.rows.length > 0) {
        anomalies.push({ page: page.page, reason: "nonempty-page-after-short-or-terminal-page" });
      }
      const pageObservations = page.rows.map((row, index) => normalizeSearchEntry(provider, row, offset + index + 1));
      for (const observation of pageObservations) {
        if (observation) observations.push(observation);
        else invalidIdentityCount++;
      }
      const keys = pageObservations.filter(Boolean).map(item => item.provider_key).sort();
      if (keys.length) {
        const fingerprint = keys.join("\n");
        if (nonemptyFingerprints.has(fingerprint)) anomalies.push({ page: page.page, reason: "repeated-provider-result-page" });
        nonemptyFingerprints.add(fingerprint);
      }
      if (page.rows.length && page.reportedTotal !== null && offset + page.rows.length > page.reportedTotal) {
        anomalies.push({ page: page.page, reason: "rows-exceed-reported-total" });
      }
      if (page.rows.length < DISCOVERY_PAGE_SIZE && page.reportedTotal !== null
        && offset + page.rows.length < page.reportedTotal) {
        anomalies.push({ page: page.page, reason: "short-page-before-reported-total" });
      }
      if (terminalPage === null && page.rows.length < DISCOVERY_PAGE_SIZE) {
        terminalPage = page.page;
        termination = "short-page";
      } else if (terminalPage === null && page.reportedTotal !== null
        && offset + page.rows.length >= page.reportedTotal) {
        terminalPage = page.page;
        termination = "reported-total-window";
      }
    }
  }
  return {
    provider, requested_pages: maxPages, pages, termination, anomalies,
    invalid_identity_rows: invalidIdentityCount,
    observations,
  };
}

export async function discoverDualRegistryMetadata({ marketplacePages, openVsxPages, fetcher = fetch, sleep = sleepDefault }) {
  intInRange(marketplacePages, 1, MAX_PAGES_PER_PROVIDER, "marketplacePages");
  intInRange(openVsxPages, 1, MAX_PAGES_PER_PROVIDER, "openVsxPages");
  if (typeof fetcher !== "function" || typeof sleep !== "function") throw new Error("A metadata transport is required.");
  const marketplace = await discoverSource("vs-marketplace", marketplacePages, fetcher, sleep);
  const openVsx = await discoverSource("openvsx", openVsxPages, fetcher, sleep);
  return [marketplace, openVsx];
}

function collapseProviderObservations(sources) {
  const byProvider = new Map();
  const providersById = new Map();
  for (const source of sources) {
    for (const observation of source.observations) {
      const [publisher, ...name] = string(observation.extension_id).split(".");
      if (!PUBLISHER.test(publisher) || !NAME.test(name.join("."))
        || !Array.isArray(observation.reported_versions) || observation.reported_versions.some(version => !VERSION.test(string(version)))
        || !Array.isArray(observation.platform_hints) || typeof observation.unresolved_version !== "boolean"
        || observation.registry !== source.provider || observation.provider_key !== `${source.provider}:${string(observation.extension_id).toLowerCase()}`
        || observation.normalized_id !== string(observation.extension_id).toLowerCase()
        || !Number.isSafeInteger(observation.rank) || observation.rank < 1 || observation.rank > MAX_PAGES_PER_PROVIDER * DISCOVERY_PAGE_SIZE) {
        throw new Error("Discovery observation disagrees with its provider source.");
      }
      const entry = byProvider.get(observation.provider_key) ?? {
        registry: observation.registry,
        extension_id: observation.extension_id,
        normalized_id: observation.normalized_id,
        provider_key: observation.provider_key,
        first_rank: observation.rank,
        versions: new Set(),
        platform_hints: new Set(),
        unresolved_observation: false,
        occurrence_count: 0,
      };
      // The same source identity may drift in ranked pagination. Do not
      // choose a later/earlier version by string or rank when they disagree.
      entry.first_rank = Math.min(entry.first_rank, observation.rank);
      entry.occurrence_count++;
      if (observation.unresolved_version || !observation.reported_versions.length) entry.unresolved_observation = true;
      for (const version of observation.reported_versions) entry.versions.add(version);
      for (const hint of observation.platform_hints) entry.platform_hints.add(hint);
      byProvider.set(observation.provider_key, entry);
      const providers = providersById.get(observation.normalized_id) ?? new Set();
      providers.add(observation.registry);
      providersById.set(observation.normalized_id, providers);
    }
  }
  return [...byProvider.values()].map(entry => {
    const versions = [...entry.versions].sort();
    const collision = providersById.get(entry.normalized_id).size > 1;
    const status = versions.length > 1 ? "version-conflict"
      : entry.unresolved_observation || versions.length !== 1 ? "unresolved" : "metadata-observed";
    return {
      registry: entry.registry,
      extension_id: entry.extension_id,
      normalized_id: entry.normalized_id,
      provider_key: entry.provider_key,
      first_rank: entry.first_rank,
      occurrence_count: entry.occurrence_count,
      observed_versions: versions,
      platform_hints: [...entry.platform_hints].sort(),
      reported_latest_version: status === "metadata-observed" ? versions[0] : null,
      status,
      observed_cross_provider_collision: collision,
      // Neither positive nor absent collision evidence in a ranked sample
      // proves global uniqueness or any artifact-byte identity.
      artifact_verified: false,
    };
  }).sort((left, right) => PROVIDERS.indexOf(left.registry) - PROVIDERS.indexOf(right.registry) || compare(left, right));
}

/**
 * Select a planning cohort with explicit provider minimums, then round-robin.
 * Rankings are separate per provider (downloads != Marketplace install rank).
 * Observed cross-provider collisions are retained in the evidence, excluded
 * from the distinct-ID target selection; no production queue consumes this.
 */
export function buildDualRegistryManifest({ sources, targetDistinct = 10_000, minMarketplace = 8_000, minOpenVsx = 1_000, observedAt = new Date().toISOString() }) {
  intInRange(targetDistinct, 2, 10_000, "targetDistinct");
  intInRange(minMarketplace, 1, targetDistinct - 1, "minMarketplace");
  intInRange(minOpenVsx, 1, targetDistinct - 1, "minOpenVsx");
  if (minMarketplace + minOpenVsx > targetDistinct) throw new Error("Provider minimums exceed the distinct-ID target.");
  if (typeof observedAt !== "string" || !Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt) throw new Error("Discovery generation time must be UTC ISO timestamp.");
  if (!Array.isArray(sources) || sources.length !== 2 || sources[0]?.provider !== PROVIDERS[0] || sources[1]?.provider !== PROVIDERS[1]) {
    throw new Error("Both registry metadata sources are required.");
  }
  const entries = collapseProviderObservations(sources);
  const eligible = Object.fromEntries(PROVIDERS.map(provider => [
    provider,
    entries.filter(entry => entry.registry === provider && entry.status === "metadata-observed" && !entry.observed_cross_provider_collision).sort(compare),
  ]));
  const minima = { "vs-marketplace": minMarketplace, openvsx: minOpenVsx };
  const selected = [];
  const next = {};
  for (const provider of PROVIDERS) {
    const count = Math.min(minima[provider], eligible[provider].length);
    selected.push(...eligible[provider].slice(0, count));
    next[provider] = count;
  }
  while (selected.length < targetDistinct) {
    let advanced = false;
    for (const provider of PROVIDERS) {
      if (selected.length === targetDistinct) break;
      const entry = eligible[provider][next[provider]];
      if (!entry) continue;
      selected.push(entry);
      next[provider]++;
      advanced = true;
    }
    if (!advanced) break;
  }
  // Balance the ordered rehearsal windows in proportion to the chosen
  // provider counts without comparing download/install magnitudes.
  const withinProvider = Object.fromEntries(PROVIDERS.map(provider => [provider, 0]));
  const orderedSelection = selected.map(entry => ({
    entry,
    position: ++withinProvider[entry.registry] / next[entry.registry],
  })).sort((left, right) => left.position - right.position ||
    PROVIDERS.indexOf(left.entry.registry) - PROVIDERS.indexOf(right.entry.registry)).map(item => item.entry);
  const selectedIds = new Set(orderedSelection.map(entry => entry.normalized_id));
  const collisions = new Set(entries.filter(entry => entry.observed_cross_provider_collision).map(entry => entry.normalized_id));
  const providerCoverage = Object.fromEntries(sources.map(source => {
    const provider = source.provider;
    const rows = entries.filter(entry => entry.registry === provider);
    return [provider, {
      requested_pages: source.requested_pages,
      fetched_pages: source.pages,
      termination: source.termination,
      pagination_anomalies: source.anomalies,
      invalid_identity_rows: source.invalid_identity_rows,
      observed_provider_identities: rows.length,
      duplicate_observations: rows.reduce((sum, row) => sum + row.occurrence_count - 1, 0),
      conflicting_versions: rows.filter(row => row.status === "version-conflict").length,
      unresolved_versions: rows.filter(row => row.status === "unresolved").length,
      observed_cross_provider_collisions: rows.filter(row => row.observed_cross_provider_collision).length,
      selectable_sample_count: eligible[provider].length,
      selected_distinct_ids: next[provider],
      minimum_distinct_ids: minima[provider],
      provider_shortfall: Math.max(0, minima[provider] - next[provider]),
    }];
  }));
  const targetMet = selectedIds.size === targetDistinct
    && PROVIDERS.every(provider => providerCoverage[provider].provider_shortfall === 0 && providerCoverage[provider].pagination_anomalies.length === 0);
  return {
    schema_version: DUAL_REGISTRY_SCHEMA,
    generated_at: observedAt,
    purpose: "metadata-discovery-rehearsal",
    queue_compatible: false,
    artifact_verified: false,
    target_distinct_extension_ids: targetDistinct,
    summary: {
      observed_provider_identities: entries.length,
      observed_distinct_extension_ids: new Set(entries.map(entry => entry.normalized_id)).size,
      observed_cross_provider_collision_ids: collisions.size,
      selected_distinct_extension_ids: selectedIds.size,
      planning_target_met: targetMet,
      selected_provider_coverage: providerCoverage,
    },
    entries,
    selected_provider_keys: orderedSelection.map(entry => entry.provider_key),
  };
}

export function encodeDualRegistryManifest(manifest) {
  const content = JSON.stringify(manifest, null, 2) + "\n";
  return { content, sha256: createHash("sha256").update(content).digest("hex") };
}
