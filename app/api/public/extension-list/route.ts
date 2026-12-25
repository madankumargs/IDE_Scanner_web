import { boundedJson } from "@/lib/admin/validation";
import { assertGateLookupSessionCurrent, beginGateLookupSession, lookupGateVerdict } from "@/lib/gateLookup";
import { parsePublicExtensionList } from "@/lib/publicExtensionList";
import { assessPublicExtensionList } from "@/lib/publicExtensionResults";
import { checkPublicExtensionRateLimit } from "@/lib/publicExtensionRateLimit";

export const dynamic = "force-dynamic";

function respond(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function POST(request: Request) {
  const limit = await checkPublicExtensionRateLimit(request);
  if (limit === "limited") return respond({ error: "Too many requests. Try again in a minute." }, 429, { "Retry-After": "60" });
  if (limit !== "allowed") return respond({ error: "Public lookup is temporarily unavailable." }, 503);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return respond({ error: "JSON is required." }, 415);
  }
  let entries;
  try {
    const body = await boundedJson(request, 16384);
    if (typeof body.text !== "string") return respond({ error: "Provide a text field." }, 400);
    entries = parsePublicExtensionList(body.text);
  } catch (error) {
    if (error instanceof Error && error.message === "Request is too large.") return respond({ error: "Request is too large." }, 413);
    if (error instanceof RangeError) return respond({ error: "Enter at most 30 lines." }, 400);
    return respond({ error: "Provide a valid JSON object." }, 400);
  }
  if (!entries.length) return respond({ error: "Enter at least one extension and version." }, 400);
  if (entries.every(entry => entry.error)) return respond({ results: await assessPublicExtensionList(entries, async () => { throw new Error(); }) });
  try {
    const session = await beginGateLookupSession(false, true);
    const results = await assessPublicExtensionList(entries, check =>
      lookupGateVerdict(check, false, { allowCompatibilityReads: false, session }));
    // Reject all results if publication changed during any lookup.
    await assertGateLookupSessionCurrent(session);
    const allUnavailable = results.some(item => item.status === "unavailable") &&
      results.every(item => item.status === "unavailable" || item.status === "invalid");
    return respond({ results }, allUnavailable ? 503 : 200, allUnavailable ? { "Retry-After": "30" } : {});
  } catch {
    return respond({ error: "Analysis service is temporarily unavailable." }, 503, { "Retry-After": "30" });
  }
}
