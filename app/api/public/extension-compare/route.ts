import { getPublicVersionSummary } from "@/lib/productData";
import { comparisonFromSummary, validComparisonId, type ComparisonSelection } from "@/lib/extensionCompare";
import { isConcreteVersion } from "@/lib/marketplaceVersion";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const id = q.get("id") || "";
  const version = q.get("version") || "";
  const pinned = q.has("scanId") || q.has("sha256") || q.has("registry");
  if (!validComparisonId(id) || (version && !isConcreteVersion(version)) || (pinned && !version))
    return Response.json({ error: "Enter an exact extension ID and valid version." }, { status: 400, headers });
  const pin: ComparisonSelection | undefined = pinned ? {
    id, version, scanId: q.get("scanId") || "", sha256: q.get("sha256") || "", registry: q.get("registry") || "",
  } : undefined;
  try {
    const summary = await getPublicVersionSummary(id, version || undefined);
    const result = summary && comparisonFromSummary(summary, id, version || undefined, pin);
    if (pinned && !result) return Response.json({ error: "The exact published scan is unavailable." }, { status: 404, headers });
    return Response.json({ items: result ? [result] : [] }, { headers });
  } catch {
    return Response.json({ error: "Public comparison data is unavailable. Try again." }, { status: 503, headers });
  }
}
