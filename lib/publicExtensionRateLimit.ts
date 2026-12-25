import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";

type PublicLimiter = { limit(input: { key: string }): Promise<{ success: boolean }> };

/** Cloudflare's rate limiter is approximate and local to each location. */
export async function checkPublicExtensionRateLimit(request: Request): Promise<"allowed" | "limited" | "unavailable"> {
  // Cloudflare sets this header at the edge. Fail closed on other runtimes.
  const address = request.headers.get("cf-connecting-ip")?.trim();
  if (!address || address.length > 64) return "unavailable";
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    const limiter = env.PUBLIC_EXTENSION_LOOKUP_LIMIT as PublicLimiter | undefined;
    if (!limiter || typeof limiter.limit !== "function") return "unavailable";
    const result = await limiter.limit({ key: `public-extension-list:${address}` });
    return result.success === true ? "allowed" : result.success === false ? "limited" : "unavailable";
  } catch {
    return "unavailable";
  }
}
