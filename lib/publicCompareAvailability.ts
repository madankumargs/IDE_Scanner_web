import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/** Presence only. Never expose binding values or environment configuration. */
export function publicCompareConfigured() {
  if (process.env.PLAYWRIGHT_TEST_FIXTURES === "1") return true;
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    const limiter = env.PUBLIC_EXTENSION_LOOKUP_LIMIT as { limit?: unknown } | undefined;
    return typeof limiter?.limit === "function";
  } catch { return false; }
}
