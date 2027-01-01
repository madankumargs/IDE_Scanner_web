import { beginCloudflareGateRead, getCloudflareGateHistoryMetadata, cloudflareGateGenerationStillCurrent } from "@/lib/cloudflareRegistry";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";
import { checkPublicExtensionRateLimit } from "@/lib/publicExtensionRateLimit";
import { attachPublicAssessments } from "@/lib/publicAssessmentNotices";
import { comparisonFromMembership, validComparisonId, validComparisonPin, type ComparisonSelection } from "@/lib/extensionCompare";
import { isConcreteVersion } from "@/lib/marketplaceVersion";

const headers = { "Cache-Control": "no-store" };

export async function handlePublicExtensionCompare(request: Request) {
  // Internal, currently unreachable from the public route. Only the active compact
  // generation can establish membership. Reissued scans absent from that generation
  // are unavailable; never search older generations or private reports.
  // Charge even malformed requests before any dynamic publication work.
  const limit = await checkPublicExtensionRateLimit(request);
  if (limit === "limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429, headers: { ...headers, "Retry-After": "60" } });
  if (limit !== "allowed") return Response.json({ error: "Public comparison is temporarily unavailable." }, { status: 503, headers });
  const url = new URL(request.url);
  const q = url.searchParams;
  const allowed = new Set(["id", "version", "scanId", "sha256", "registry", "platform"]);
  const id = q.get("id") || "";
  const version = q.get("version") || "";
  const pinned = ["scanId", "sha256", "registry", "platform"].some(key => q.has(key));
  const pin: ComparisonSelection | undefined = pinned ? { id, version, scanId: q.get("scanId") || "",
    sha256: q.get("sha256") || "", registry: q.get("registry") || "", platform: q.get("platform") || "" } : undefined;
  if (url.search.length > 1000 || [...q.keys()].some(key => !allowed.has(key) || q.getAll(key).length !== 1) ||
    !validComparisonId(id) || (version && !isConcreteVersion(version)) || (pin && !validComparisonPin(pin)))
    return Response.json({ error: "Provide a valid exact release, scan, digest, registry and platform." }, { status: 400, headers });
  try {
    const session = await beginCloudflareGateRead(hasAccuracyGateAttestation, false);
    if (!session || session.legacyInventory) return Response.json({ error: "Public publication evidence is unavailable." }, { status: 503, headers });
    const rows = await getCloudflareGateHistoryMetadata(id, session);
    const matches = comparisonFromMembership(rows, id, version || undefined, pin);
    if (pin && matches.length !== 1) return Response.json({ error: "The exact public scan is unavailable." }, { status: 404, headers });
    const items = await Promise.all(matches.map(async match => {
      if (!pin) return match;
      const [notice] = await attachPublicAssessments([{ scan_id: pin.scanId, extension_id: pin.id,
        version: pin.version, artifact_sha256: pin.sha256 }]);
      return { ...match, column: { ...match.column, assessmentCurrent: false,
        noticeAvailability: notice.report_notice_availability,
        notice: notice.report_notice ? { state: notice.report_notice.state, note: notice.report_notice.public_note } : null } };
    }));
    if (!await cloudflareGateGenerationStillCurrent(session))
      return Response.json({ error: "Publication changed. Retry the exact scan." }, { status: 503, headers });
    return Response.json({ items }, { headers });
  } catch {
    return Response.json({ error: "Public comparison data is unavailable. Try again." }, { status: 503, headers });
  }
}
