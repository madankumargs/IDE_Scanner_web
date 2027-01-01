import { boundedJson } from "./admin/validation";
import { assessPublicExtensionList } from "./publicExtensionResults";
import { parsePublicExtensionList } from "./publicExtensionList";
import type { GateResult } from "./gateLookup";

/**
 * An implementation must atomically reserve against a single account-wide UTC
 * day ceiling across all locations. Never key by client or pasted content.
 * No implementation or activation is provided here. Reservations are consumed
 * before any reads, including failed reads, and must not be refunded.
 */
export type DailyReservation = (input: { day: string; units: number }) =>
  Promise<"reserved" | "exhausted" | "unavailable">;

type Dependencies<S> = {
  limit: (request: Request) => Promise<"allowed" | "limited" | "unavailable">;
  reserve: DailyReservation;
  begin: () => Promise<S>;
  lookup: (check: { extension: string; version: string }, session: S) => Promise<GateResult>;
  verify: (session: S) => Promise<void>;
  now?: () => Date;
};

function respond(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Internal only. The public route remains disabled independently of dependencies. */
export async function handlePublicExtensionList<S>(request: Request, deps: Dependencies<S>) {
  try {
    const limit = await deps.limit(request);
    if (limit === "limited") return respond({ error: "Too many requests. Try again in a minute." }, 429, { "Retry-After": "60" });
    if (limit !== "allowed") return respond({ error: "Public lookup is temporarily unavailable." }, 503);
  } catch {
    return respond({ error: "Public lookup is temporarily unavailable." }, 503);
  }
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
  const units = new Set(entries.filter(entry => !entry.error)
    .map(entry => JSON.stringify([entry.extension.toLowerCase(), entry.version]))).size;
  if (!units) return respond({ results: await assessPublicExtensionList(entries, async () => { throw new Error(); }) });
  try {
    const day = (deps.now?.() || new Date()).toISOString().slice(0, 10);
    const reservation = await deps.reserve({ day, units });
    if (reservation === "exhausted") return respond({ error: "Daily lookup budget exhausted." }, 429);
    if (reservation !== "reserved") return respond({ error: "Public lookup is temporarily unavailable." }, 503);
    const session = await deps.begin();
    const results = await assessPublicExtensionList(entries, check => deps.lookup(check, session));
    await deps.verify(session);
    const allUnavailable = results.some(item => item.status === "unavailable") &&
      results.every(item => item.status === "unavailable" || item.status === "invalid");
    return respond({ results }, allUnavailable ? 503 : 200, allUnavailable ? { "Retry-After": "30" } : {});
  } catch {
    return respond({ error: "Analysis service is temporarily unavailable." }, 503, { "Retry-After": "30" });
  }
}
