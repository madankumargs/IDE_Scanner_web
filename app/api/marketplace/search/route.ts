import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { buildDiscoveryResponse } from "@/lib/discovery";
import { withMarketplaceRemoval } from "@/lib/marketplaceRemovals";
import { discoverMarketplace, type MarketplaceRegistry } from "@/lib/marketplace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cachedSearch = unstable_cache(async (query: string, registry?: MarketplaceRegistry) => {
  const result = await discoverMarketplace(query, 50, registry);
  // Leave partial failures out of the shared search cache.
  if (result.unavailable.length) throw new PartialDiscovery(result);
  return result;
}, ["registry-search-v5"], { revalidate: 900, tags: ["registry-search"] });

class PartialDiscovery extends Error {
  constructor(readonly result: Awaited<ReturnType<typeof discoverMarketplace>>) {
    super("A marketplace did not respond.");
  }
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get("q")?.trim() || "";
  const registry = params.get("registry") || undefined;
  if (query.length > 300 || (registry !== undefined && registry !== "vs-marketplace" && registry !== "openvsx")) {
    return NextResponse.json({ error: "Use a shorter query and a supported marketplace." }, { status: 400 });
  }
  if (!query) return NextResponse.json(buildDiscoveryResponse("", []));
  try {
    const { items } = await cachedSearch(query, registry);
    return NextResponse.json(withMarketplaceRemoval(buildDiscoveryResponse(query, items, "registry-cache"), registry), {
      headers: { "Cache-Control": "public, max-age=60, s-maxage=900, stale-while-revalidate=900" },
    });
  } catch (error) {
    if (error instanceof PartialDiscovery) {
      return NextResponse.json({
        ...withMarketplaceRemoval(buildDiscoveryResponse(query, error.result.items), registry),
        unavailable_registries: error.result.unavailable,
      }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "Registry search is temporarily unavailable. Please retry.", code: "registry_unavailable", results: [] }, { status: 502 });
  }
}
