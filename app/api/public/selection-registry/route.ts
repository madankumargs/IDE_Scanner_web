import { isConcreteVersion } from "@/lib/marketplaceVersion";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

// Dormant until an approved daily public-read budget and exact membership
// fixture are available. Never query a public data source for request input here.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const keys = ["id", "version", "scanId", "sha256"] as const;
  const invalid = () => Response.json({ error: "Invalid release identity." }, { status: 400, headers });
  if (request.url.length > 1024 || [...params.keys()].some(key => !keys.some(allowed => allowed === key)) ||
      keys.some(key => params.getAll(key).length !== 1)) return invalid();
  const [id, version, scanId, sha256] = keys.map(key => params.get(key)!);
  if (!/^[\w-]{1,128}\.[\w.-]{1,128}$/.test(id) || version.length > 128 || !isConcreteVersion(version) ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(scanId) || !/^[a-f0-9]{64}$/i.test(sha256)) return invalid();
  return Response.json({ error: "Public release registry lookup is unavailable." }, { status: 503, headers });
}
