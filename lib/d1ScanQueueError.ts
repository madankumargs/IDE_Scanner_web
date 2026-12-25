/**
 * D1 code 7500 is shared by several failure classes. Only an explicit
 * provider message identifies capacity vs the daily read/write quotas.
 * Never log the raw message, SQL, arguments, stack or request credentials.
 */
export type D1ScanQueueFailure = "storage_capacity" | "daily_read_quota" | "daily_write_quota" | "unclassified";

export function classifyD1ScanQueueError(error: unknown): D1ScanQueueFailure {
  // Cloudflare may wrap an inner error in cause. Inspect only bounded message
  // strings; do not serialize error objects or inspect request data.
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 4; depth++) {
    if (typeof current === "string") { messages.push(current.slice(0, 1024)); break; }
    if (typeof current !== "object") break;
    const value = current as { message?: unknown; cause?: unknown };
    if (typeof value.message === "string") messages.push(value.message.slice(0, 1024));
    if (value.cause === current) break;
    current = value.cause;
  }
  const message = messages.join(" ");
  if (/exceeded maximum (?:db|database) size|(?:database|storage) size limit|maximum account storage limit|\bSQLITE_FULL\b/i.test(message)) return "storage_capacity";
  if (/daily row[-\s]+read(?:s)? limit|free tier daily row reads/i.test(message)) return "daily_read_quota";
  if (/daily row[-\s]+write(?:s)? limit|free tier daily row writes/i.test(message)) return "daily_write_quota";
  return "unclassified";
}

/** Explicit D1 provenance for callers that must distinguish infrastructure
 * failure from semantic validation. Code 7500 alone does not identify a
 * capacity category; it only proves the provider failure. Bound the same
 * cause chain as the classifier and never serialize provider details.
 * A marker inside an advisory or artifact message is not provenance. */
export function isD1ProviderError(error: unknown): boolean {
  const marker = /^(?:Error:\s*)?(?:Cloudflare\s+)?D1_(?:ERROR|EXEC_ERROR)(?:[:\s]|$)/i;
  // Some provider versions expose the explicit quota/capacity error directly
  // instead of a D1_ERROR wrapper. Only recognize the provider-shaped prefix,
  // never the same words embedded in a semantic artifact/advisory message.
  const directProvider = /^(?:Error:\s*)?(?:Cloudflare\s+(?:D1\s+)?)?(?:SQLITE_FULL\b|exceeded maximum (?:db|database) size\b|(?:database|storage) size limit\b|maximum account storage limit\b|your account has exceeded D1['’]s maximum account storage limit\b|(?:free tier )?daily row[-\s]+(?:read|write)s? limit\b)/i;
  const providerMessage = (message: string) => { const bounded = message.slice(0, 1024).trimStart(); return marker.test(bounded) || directProvider.test(bounded); };
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 4; depth++) {
    if (current === 7500) return true;
    if (typeof current === "string") return providerMessage(current);
    if (typeof current !== "object") return false;
    const value = current as { message?: unknown; cause?: unknown; code?: unknown; name?: unknown };
    if (value.code === 7500 || value.code === "7500" || value.code === "D1_ERROR" || value.code === "D1_EXEC_ERROR") return true;
    if (value.name === "D1Error" || value.name === "D1_ERROR" || value.name === "D1_EXEC_ERROR") return true;
    if (typeof value.message === "string" && providerMessage(value.message)) return true;
    if (value.cause === current) return false;
    current = value.cause;
  }
  return false;
}

export function scanQueueFailureResponse(failure: D1ScanQueueFailure, now = new Date()): { status: 507 | 429 | 503; body: { error: string; code: string }; headers: Record<string, string> } {
  if (failure === "storage_capacity") return {
    status: 507,
    body: { error: "Scan storage is at capacity; operator intervention is required.", code: "scan_storage_capacity_exceeded" },
    headers: { "Cache-Control": "no-store" },
  };
  if (failure === "daily_read_quota" || failure === "daily_write_quota") {
    const reset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const retryAfter = String(Math.max(60, Math.ceil((reset - now.getTime()) / 1000)));
    const kind = failure === "daily_read_quota" ? "read" : "write";
    return {
      status: 429,
      body: { error: "The scan queue is paused until the D1 daily row-" + kind + " limit resets.", code: failure },
      headers: { "Cache-Control": "no-store", "Retry-After": retryAfter },
    };
  }
  return {
    status: 503,
    body: { error: "The scan queue is temporarily unavailable; retry shortly.", code: "scan_queue_unavailable" },
    headers: { "Cache-Control": "no-store" },
  };
}
