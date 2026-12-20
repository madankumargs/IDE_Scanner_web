import { observedFetch } from "@/lib/admin/telemetry";
import type { MarketplaceSearchResult } from "@/lib/types";
import { DEFAULT_DEEP_SCAN_SUPPORT_REASON } from "@/lib/deepScanSupport";
import { isConcreteVersion } from "@/lib/marketplaceVersion";

export { isConcreteVersion } from "@/lib/marketplaceVersion";

const GALLERY_URL = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1";

type GalleryExtension = {
  extensionName?: string;
  displayName?: string;
  shortDescription?: string;
  lastUpdated?: string;
  publisher?: { publisherName?: string; displayName?: string; isDomainVerified?: boolean; flags?: string };
  versions?: Array<{ version?: string; lastUpdated?: string; files?: Array<{ assetType?: string; source?: string }> }>;
  statistics?: Array<{ statisticName?: string; value?: number }>;
};

export type MarketplaceRegistry = NonNullable<MarketplaceSearchResult["registry"]>;

export async function searchMarketplace(query: string, limit = 50): Promise<MarketplaceSearchResult[]> {
  return (await discoverMarketplace(query, limit)).items;
}

export async function discoverMarketplace(query: string, limit = 50, registry?: MarketplaceRegistry) {
  const identity = tryNormalizeMarketplaceId(query);
  const requestedRegistry = registry || marketplaceUrlRegistry(query);
  const providers: MarketplaceRegistry[] = requestedRegistry ? [requestedRegistry] : ["vs-marketplace", "openvsx"];
  const providerLimit = Math.min(100, Math.max(50, limit));
  const compactQuery = compactSearchText(query);
  const matchesName = (item: MarketplaceSearchResult) =>
    Boolean(compactQuery) && compactSearchText(item.display_name) === compactQuery;
  const responses = await Promise.allSettled(providers.map(async (provider) => {
    if (identity) {
      const exact = await resolveMarketplaceSource(identity, provider);
      return exact ? [exact] : [];
    }
    const search = provider === "openvsx" ? searchOpenVsx : searchVsMarketplace;
    const first = await search(query, providerLimit);
    if (first.some(matchesName)) return first;
    const variants = await Promise.allSettled(marketplaceSearchVariants(query).slice(0, 5)
      .map((variant) => search(variant, providerLimit)));
    return first.concat(variants.flatMap((result) => result.status === "fulfilled" ? result.value : []));
  }));
  const unavailable = providers.filter((_, index) => responses[index].status === "rejected");
  if (unavailable.length === providers.length) throw new Error("No requested marketplace could be reached.");
  const unique = new Map<string, MarketplaceSearchResult>();
  for (const response of responses) {
    if (response.status !== "fulfilled") continue;
    for (const item of response.value) {
      const key = `${item.registry}:${item.extension_id.toLowerCase()}`;
      if (!unique.has(key)) unique.set(key, item);
    }
  }
  const items = [...unique.values()]
    .sort((left, right) => Number(matchesName(right)) - Number(matchesName(left)) || relevance(right, query) - relevance(left, query))
    .slice(0, limit);
  return { items, unavailable };
}

export function resolveMarketplaceSource(extensionId: string, registry: MarketplaceRegistry, version?: string) {
  const normalized = normalizeMarketplaceId(extensionId);
  return registry === "openvsx" ? resolveOpenVsxExtension(normalized, version) : resolveVsMarketplaceExtension(normalized, version);
}

function marketplaceSearchVariants(query: string): string[] {
  const clean = query.trim();
  const variants = new Set<string>();
  const add = (value: string) => {
    const candidate = value.trim();
    if (candidate && candidate.toLocaleLowerCase() !== clean.toLocaleLowerCase()) variants.add(candidate);
  };
  const spacedCamelCase = clean.replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2");
  add(spacedCamelCase);
  // Split after camel-case expansion as well as punctuation. For example,
  // "VyperGuard" must also search "Vyper" so a low-install extension can be
  // recovered from the Marketplace's token-ranked results.
  const words = spacedCamelCase.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length > 1) {
    add(words.join(""));
    add(words.join("-"));
    // Searching individual meaningful terms recovers low-install extensions
    // when the Marketplace does not rank the full multi-word phrase highly.
    for (const word of words) if (word.length > 2) add(word);
  }
  return [...variants];
}

function compactSearchText(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

async function searchVsMarketplace(query: string, limit: number): Promise<MarketplaceSearchResult[]> {
  const response = await registryFetch(GALLERY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 10, value: query }], pageNumber: 1, pageSize: Math.min(limit, 100), sortBy: 4 }], flags: 914 }),
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`VS Marketplace search returned ${response.status}`);
  const data = await response.json() as { results?: Array<{ extensions?: GalleryExtension[] }> };
  return (data.results?.[0]?.extensions || []).map(normalizeExtension).filter((item): item is MarketplaceSearchResult => Boolean(item));
}

export async function listPublisherExtensions(
  publisher: string,
  limit = 100,
): Promise<MarketplaceSearchResult[]> {
  const clean = publisher.trim();
  if (!/^[\w-]{1,128}$/.test(clean)) throw new Error("Publisher identity is invalid.");
  const response = await registryFetch(GALLERY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
    body: JSON.stringify({
      filters: [{ criteria: [{ filterType: 18, value: clean }], pageNumber: 1, pageSize: Math.min(limit, 100), sortBy: 4 }],
      flags: 914,
    }),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`VS Marketplace publisher lookup returned ${response.status}`);
  const data = await response.json() as { results?: Array<{ extensions?: GalleryExtension[] }> };
  return (data.results?.[0]?.extensions || [])
    .map(normalizeExtension)
    .filter((item): item is MarketplaceSearchResult => Boolean(item))
    .filter((item) => item.publisher.toLocaleLowerCase() === clean.toLocaleLowerCase())
    .sort((left, right) => right.install_count - left.install_count);
}

async function searchOpenVsx(query: string, limit: number): Promise<MarketplaceSearchResult[]> {
  const response = await registryFetch(`https://open-vsx.org/api/-/search?query=${encodeURIComponent(query)}&size=${Math.min(limit, 100)}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Open VSX search returned ${response.status}`);
  const data = await response.json() as { extensions?: OpenVsxExtension[] };
  return (data.extensions || []).map(normalizeOpenVsx).filter((item): item is MarketplaceSearchResult => Boolean(item));
}

export async function resolveMarketplaceExtension(extensionId: string): Promise<MarketplaceSearchResult> {
  const normalized = normalizeMarketplaceId(extensionId);
  const registry = marketplaceUrlRegistry(extensionId);
  if (registry) {
    const item = await resolveMarketplaceSource(normalized, registry);
    if (!item) throw new Error(`Extension ${normalized} was not found on the requested marketplace.`);
    return item;
  }
  const direct = await resolveExactExtension(normalized);
  if (direct) return direct;
  const results = await searchMarketplace(normalized, 25);
  const exact = results.find((item) => item.extension_id.toLowerCase() === normalized.toLowerCase());
  if (!exact) {
    const openvsx = await resolveOpenVsxExtension(normalized);
    if (openvsx) return openvsx;
    throw new Error(`Extension ${normalized} was not found on VS Marketplace or Open VSX.`);
  }
  return exact;
}

async function resolveExactExtension(extensionId: string): Promise<MarketplaceSearchResult | null> {
  // An exact VS Marketplace identity is the primary answer. Waiting for a
  // secondary registry made a simple extension lookup feel broken whenever
  // Open VSX was slow, even though the requested extension was already known.
  try {
    const marketplace = await resolveVsMarketplaceExtension(extensionId);
    if (marketplace) return marketplace;
  } catch { /* Fall through to Open VSX when Marketplace is unavailable. */ }
  try { return await resolveOpenVsxExtension(extensionId); } catch { return null; }
}

async function resolveVsMarketplaceExtension(extensionId: string, version?: string): Promise<MarketplaceSearchResult | null> {
  // Historical support depends on that version's own files. IncludeVersions (1)
  // and IncludeFiles (2) are only needed together for an older release.
  const response = await registryFetch(GALLERY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: extensionId }], pageNumber: 1, pageSize: 1 }], flags: version ? 3 : 914 }),
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`VS Marketplace lookup returned ${response.status}`);
  const data = await response.json() as { results?: Array<{ extensions?: GalleryExtension[] }> };
  const raw = data.results?.[0]?.extensions?.[0];
  if (!raw) return null;
  const item = normalizeExtension(version ? { ...raw, versions: raw.versions?.filter(entry => entry.version === version) } : raw);
  return item?.extension_id.toLowerCase() === extensionId.toLowerCase() ? item : null;
}

export async function listMarketplaceVersions(extensionId: string, registry?: MarketplaceRegistry): Promise<Array<{ extension_id: string; version: string; registry: "vs-marketplace" | "openvsx"; published_at: string; download_url: string; is_latest: boolean; scan_state: "not_scanned" }>> {
  const normalized = normalizeMarketplaceId(extensionId);
  const [publisher, ...nameParts] = normalized.split(".");
  const name = nameParts.join(".");
  const marketplace = registry === "openvsx" ? null : await registryFetch(GALLERY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
    // The version list is enough for the release timeline. Do not request the
    // package assets for every historical version; large extensions can return
    // several megabytes here and make an edge-rendered profile exceed Worker
    // CPU limits before the page can be sent.
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: normalized }], pageNumber: 1, pageSize: 1 }], flags: 1 }),
    cache: "no-store",
  }).then(async (response) => response.ok ? response.json() as Promise<{ results?: Array<{ extensions?: GalleryExtension[] }> }> : null).catch(() => null);
  const raw = marketplace?.results?.[0]?.extensions?.[0];
  const uniqueVersions = [...new Map((raw?.versions || []).filter((item) => item.version).map((item) => [String(item.version), item])).values()];
  const versions = uniqueVersions.map((item, index) => ({ extension_id: normalized, version: String(item.version), registry: "vs-marketplace" as const, published_at: String(item.lastUpdated || ""), download_url: `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${encodeURIComponent(publisher)}/vsextensions/${encodeURIComponent(name)}/${encodeURIComponent(String(item.version))}/vspackage`, is_latest: index === 0, scan_state: "not_scanned" as const }));
  if (versions.length || registry === "vs-marketplace") return versions;

  return (await openVsxProfile(normalized).catch(() => null))?.versions || [];
}

export async function openVsxProfile(id: string, timeoutMs = REGISTRY_TIMEOUT_MS) {
  const extensionId = normalizeMarketplaceId(id);
  const raw = await fetchOpenVsxMetadata(extensionId, undefined, timeoutMs);
  const extension = raw && normalizeOpenVsx(raw);
  if (!extension || extension.extension_id.toLowerCase() !== extensionId.toLowerCase()) return null;
  const all = Object.keys(raw?.allVersions || {}).filter(isConcreteVersion);
  const versionValues = [...new Set([extension.version, ...all].filter(isConcreteVersion))];
  const versions = versionValues.map((version) => ({
    extension_id: extension.extension_id,
    version,
    registry: "openvsx" as const,
    published_at: version === extension.version ? extension.last_updated : "",
    download_url: version === extension.version ? extension.download_url || "" : "",
    is_latest: version === extension.version,
    scan_state: "not_scanned" as const,
  }));
  return { extension, versions };
}

export function marketplaceVsixUrl(item: MarketplaceSearchResult): string {
  if (item.download_url) return item.download_url;
  const [, name] = item.extension_id.split(".", 2);
  return `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${encodeURIComponent(item.publisher)}/vsextensions/${encodeURIComponent(name)}/${encodeURIComponent(item.version)}/vspackage`;
}

export function deepScanSupportError(item: MarketplaceSearchResult | null | undefined): string | null {
  if (item?.scan_supported !== false) return null;
  return item?.scan_support_reason || DEFAULT_DEEP_SCAN_SUPPORT_REASON;
}

export function marketplaceUrlRegistry(value: string): MarketplaceRegistry | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return undefined;
    if (url.hostname === "open-vsx.org") return "openvsx";
    if (url.hostname === "marketplace.visualstudio.com") return "vs-marketplace";
  } catch { /* Plain search terms do not select a registry. */ }
}

export function normalizeMarketplaceId(value: string): string {
  let id = value.trim();
  const vscodePrefix = "vscode:extension/";
  if (id.toLowerCase().startsWith(vscodePrefix)) {
    id = id.slice(vscodePrefix.length).split(/[?#]/, 1)[0];
  } else {
    const registry = marketplaceUrlRegistry(id);
    if (registry === "vs-marketplace") id = new URL(id).searchParams.get("itemName") || "";
    if (registry === "openvsx") {
      const match = new URL(id).pathname.match(/^\/(?:extension|api)\/([\w-]+)\/([\w.-]+)(?:\/|$)/);
      id = match ? `${match[1]}.${match[2]}` : "";
    }
  }
  if (!/^[\w-]{1,128}\.[\w.-]{1,128}$/.test(id)) throw new Error("Use publisher.extension, a registry URL, or a vscode:extension/ URI.");
  return id;
}

function tryNormalizeMarketplaceId(value: string): string | null {
  try { return normalizeMarketplaceId(value); } catch { return null; }
}

function relevance(item: MarketplaceSearchResult, query: string): number {
  const needle = query.trim().toLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  const id = item.extension_id.toLowerCase();
  const name = item.display_name.toLowerCase();
  const description = item.short_description.toLowerCase();
  let score = 0;
  if (id === needle || name === needle) score += 1000;
  if (id.startsWith(needle) || name.startsWith(needle)) score += 300;
  for (const term of terms) {
    if (name.includes(term)) score += 80;
    if (id.includes(term)) score += 55;
    if (description.includes(term)) score += 10;
  }
  if (item.publisher.toLowerCase() === needle || item.publisher_display_name.toLowerCase() === needle) score += 500;
  if (item.publisher_verified) score += 4;
  const popularity = Math.min(Math.log10(Math.max(1, item.install_count)), 8);
  const ratingConfidence = item.rating_count > 0 ? Math.min(item.rating_count / 1000, 2) : 0;
  return score + popularity + ratingConfidence;
}

function normalizeExtension(raw: GalleryExtension): MarketplaceSearchResult | null {
  const publisher = raw.publisher?.publisherName || "";
  const name = raw.extensionName || "";
  const version = raw.versions?.[0];
  if (!publisher || !name || !version?.version) return null;
  const stats = Object.fromEntries((raw.statistics || []).map((item) => [item.statisticName?.toLowerCase(), item.value || 0]));
  const icon = version.files?.find((item) => item.assetType === "Microsoft.VisualStudio.Services.Icons.Small") || version.files?.find((item) => item.assetType === "Microsoft.VisualStudio.Services.Icons.Default");
  const assetTypes = (version.files || []).map((item) => String(item.assetType || "")).filter(Boolean);
  const hasVsCodeManifest = assetTypes.includes("Microsoft.VisualStudio.Code.Manifest");
  const hasVisualStudioVsix = assetTypes.some((assetType) => {
    const normalized = assetType.toLowerCase();
    return normalized.endsWith(".vsix") || normalized.endsWith("vsixpackage");
  });
  const scanSupported = assetTypes.length ? hasVsCodeManifest || hasVisualStudioVsix : undefined;
  return {
    extension_id: `${publisher}.${name}`,
    display_name: raw.displayName || name,
    publisher,
    publisher_display_name: raw.publisher?.displayName || publisher,
    // `flags` is a listing flag and is returned as "verified" for publishers
    // that are not domain verified. Only the explicit domain-verification bit
    // is safe to present as a verified publisher badge.
    publisher_verified: raw.publisher?.isDomainVerified === true,
    short_description: raw.shortDescription || "",
    version: version.version,
    last_updated: version.lastUpdated || raw.lastUpdated || "",
    install_count: Number(stats.install || 0),
    rating_average: Number(stats.averagerating || 0),
    rating_count: Number(stats.ratingcount || 0),
    icon_url: icon?.source || "",
    registry: "vs-marketplace",
    readme_url: version.files?.find((item) => item.assetType === "Microsoft.VisualStudio.Services.Content.Details")?.source,
    scan_supported: scanSupported,
    scan_support_reason: undefined,
  };
}

type OpenVsxExtension = { allVersions?: Record<string, string>; name?: string; namespace?: string; version?: string; displayName?: string; description?: string; verified?: boolean; downloadCount?: number; averageRating?: number; reviewCount?: number; timestamp?: string; files?: { download?: string; icon?: string; readme?: string } };

function normalizeOpenVsx(raw: OpenVsxExtension): MarketplaceSearchResult | null {
  const { namespace: publisher, name, version } = raw;
  if (!publisher || !name || !version) return null;
  return { extension_id: `${publisher}.${name}`, display_name: raw.displayName || name, publisher, publisher_display_name: publisher, publisher_verified: raw.verified === true, short_description: raw.description || "", version, last_updated: raw.timestamp || "", install_count: Number(raw.downloadCount || 0), rating_average: Number(raw.averageRating || 0), rating_count: Number(raw.reviewCount || 0), icon_url: raw.files?.icon || "", registry: "openvsx", readme_url: raw.files?.readme, download_url: raw.files?.download || "", scan_supported: true };
}

async function resolveOpenVsxExtension(extensionId: string, version?: string): Promise<MarketplaceSearchResult | null> {
  const raw = await fetchOpenVsxMetadata(extensionId, version);
  const item = raw && normalizeOpenVsx(raw);
  return item?.extension_id.toLowerCase() === extensionId.toLowerCase() && (!version || item.version === version) ? item : null;
}

async function fetchOpenVsxMetadata(extensionId: string, version?: string, timeoutMs?: number): Promise<OpenVsxExtension | null> {
  const [publisher, ...nameParts] = extensionId.split(".");
  const name = nameParts.join(".");
  const suffix = version ? `/${encodeURIComponent(version)}` : "";
  const response = await registryFetch(`https://open-vsx.org/api/${encodeURIComponent(publisher)}/${encodeURIComponent(name)}${suffix}`, { cache: "no-store" }, timeoutMs);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Open VSX lookup returned ${response.status}`);
  return response.json();
}

export async function marketplaceReadmeUrl(extensionId: string, version: string, registry: MarketplaceRegistry) {
  if (!isConcreteVersion(version)) return null;
  const identity = normalizeMarketplaceId(extensionId);
  if (registry === "openvsx") return (await resolveOpenVsxExtension(identity, version))?.readme_url || null;
  const item = await resolveVsMarketplaceExtension(identity);
  return item?.version === version ? item.readme_url || null : null;
}

const REGISTRY_TIMEOUT_MS = 3_500;

async function registryFetch(input: RequestInfo | URL, init: RequestInit, timeoutMs = REGISTRY_TIMEOUT_MS): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  const provider = String(input).startsWith("https://open-vsx.org/") ? "openvsx" : "marketplace";
  try {
    return await observedFetch(provider, "registry_lookup", input, { ...init, signal });
  } catch (error) {
    throw new Error(`The ${provider === "openvsx" ? "Open VSX" : "VS Marketplace"} request failed.`, { cause: error });
  }
}

