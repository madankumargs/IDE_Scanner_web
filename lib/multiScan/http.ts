import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { boundedJson, sameOrigin } from "@/lib/admin/validation";
import { authenticated, AuthenticationError } from "@/lib/auth";
import { runtimeEnv } from "@/lib/runtimeEnv";
import { BatchError } from "./repository";
import { SelectionError } from "./validation";

type LimitName = "MULTI_SCAN_CREATE_LIMIT" | "MULTI_SCAN_RETRY_LIMIT";
type Limiter = { limit(input: { key: string }): Promise<{ success: boolean }> };
const MAX_BODY_BYTES = 8192;

export function batchResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", ...extraHeaders } });
}

export async function batchRequest(
  request: Request,
  action: (userId: string, body: Record<string, unknown>) => Promise<Response>,
  limitName?: LimitName,
  requireExpectedUser = false,
): Promise<Response> {
  if (runtimeEnv("MULTI_SCAN_ENABLED") !== "true") return batchResponse({ error: "Not found." }, 404);
  try {
    const session = await authenticated(request);
    if (session.provider !== "cloudflare") throw new AuthenticationError("Cloudflare session required.");
    const userId = session.user.id;
    const expected = request.headers.get("X-Expected-User");
    if (expected !== null && expected !== userId) return batchResponse({ error: "Your account changed. Refresh your basket.", code: "principal_changed" }, 409);
    if (!limitName) return await action(userId, {});

    if (!sameOrigin(request)) return batchResponse({ error: "Origin rejected." }, 403);
    if (requireExpectedUser && request.headers.get("X-Expected-User") !== userId) {
      return batchResponse({ error: "Your account changed. Refresh your basket before submitting.", code: "principal_changed" }, 409);
    }
    const env = getCloudflareContext().env as unknown as Record<LimitName, Limiter>;
    const { success } = await env[limitName].limit({ key: userId });
    if (success !== true) {
      return batchResponse({ error: "Too many requests. Try again in a minute.", code: "rate_limited" }, 429, { "Retry-After": "60" });
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return batchResponse({ error: "JSON is required." }, 415);
    }
    let body: Record<string, unknown>;
    try {
      body = await boundedJson(request, MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof Error && error.message === "Request is too large.") return batchResponse({ error: error.message }, 413);
      return batchResponse({ error: "A valid JSON object is required." }, 400);
    }
    return await action(userId, body);
  } catch (error) {
    if (error instanceof AuthenticationError) return batchResponse({ error: "Sign in to use multi-scanning.", code: "auth_required" }, 401);
    if (error instanceof BatchError || error instanceof SelectionError) {
      return batchResponse({ error: error.message }, error.status);
    }
    return batchResponse({ error: "Multi-scanning is temporarily unavailable." }, 503);
  }
}
