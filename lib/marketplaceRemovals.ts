import snapshot from "./marketplaceRemovals.snapshot.json";
import { marketplaceUrlRegistry } from "@/lib/marketplace";
import type { DiscoveryResponse, MarketplaceSearchResult } from "@/lib/types";

const source = "https://github.com/microsoft/vsmarketplace/blob/main/RemovedPackages.md";
const removals = new Map(snapshot.entries.map(([id, removedOn, reason]) => [id, { removedOn, reason }] as const));

export function withMarketplaceRemoval(
  result: DiscoveryResponse,
  registry?: MarketplaceSearchResult["registry"],
): DiscoveryResponse {
  const id = result.normalized_query?.toLowerCase();
  if (!id || registry === "openvsx" || marketplaceUrlRegistry(result.query) === "openvsx") return result;
  const removal = removals.get(id);
  if (!removal) return result;
  // The history has no version scope. Never apply it as a verdict to an available release.
  const current = result.exact_matches ?? (result.exact_match ? [result.exact_match] : []);
  if (current.some((item) => item.registry !== "openvsx" && item.extension_id.toLowerCase() === id)) return result;
  return { ...result, marketplace_removal: { extension_id: id, removed_on: removal.removedOn, reason: removal.reason, source_url: source } };
}
