import { getPublicRegistryProduct } from "@/lib/publicRegistrySnapshot";
import { isConcreteVersion } from "@/lib/marketplaceVersion";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
let activeLookups = 0;
const MAX_ACTIVE_LOOKUPS = 8;

export async function GET(request: Request) {
  if (request.url.length > 1024) return Response.json({ error: "Invalid release identity." }, { status: 400, headers });
  const params = new URL(request.url).searchParams;
  const keys = ["id", "version", "scanId", "sha256"] as const;
  if (keys.some(key => params.getAll(key).length !== 1)) return Response.json({ error: "Invalid release identity." }, { status: 400, headers });
  const [id, version, scanId, sha256] = keys.map(key => params.get(key)!);
  if (!/^[\w-]{1,128}\.[\w.-]{1,128}$/.test(id) || version.length > 128 || !isConcreteVersion(version) ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(scanId) || !/^[a-f0-9]{64}$/i.test(sha256)) {
    return Response.json({ error: "Invalid release identity." }, { status: 400, headers });
  }
  if (activeLookups >= MAX_ACTIVE_LOOKUPS) return Response.json({ error: "Public lookup is busy. Try again." }, { status: 503, headers });
  activeLookups++;
  try {
    const product = await getPublicRegistryProduct(id, "summary");
    const missing = () => Response.json({ error: "Public release registry unavailable." }, { status: 404, headers });
    if (!product || product.extension?.id?.toLowerCase() !== id.toLowerCase() || !Array.isArray(product.versions)) return missing();
    const candidates = product.versions.filter(row => row && typeof row.extension_id === "string" &&
      row.extension_id.toLowerCase() === id.toLowerCase() && row.version === version && row.latest_scan_id === scanId);
    if (!candidates.length) return missing();
    const exact = candidates.filter(row => typeof row.artifact_sha256 === "string" && row.artifact_sha256.toLowerCase() === sha256.toLowerCase());
    if (!exact.length) return missing();
    const registries = new Set(candidates.map(row => row.registry));
    if (exact.length !== candidates.length || registries.size !== 1) return Response.json({ error: "Conflicting public release evidence." }, { status: 409, headers });
    const registry = exact[0].registry;
    if (registry !== "vs-marketplace" && registry !== "openvsx") return missing();
    const productRegistry = product.extension.registry;
    if (productRegistry && productRegistry !== registry) return Response.json({ error: "Conflicting public release registry." }, { status: 409, headers });
    return Response.json({ registry }, { headers });
  } catch {
    return Response.json({ error: "Public release registry unavailable." }, { status: 503, headers });
  } finally { activeLookups--; }
}
