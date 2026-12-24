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
