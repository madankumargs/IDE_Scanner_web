import { batchRequest, batchResponse } from "@/lib/multiScan/http";
import { createBatch, listBatches } from "@/lib/multiScan/repository";

export async function GET(request: Request) {
  return batchRequest(request, async userId => {
    const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined;
    return batchResponse(await listBatches(userId, cursor));
  });
}

export async function POST(request: Request) {
  return batchRequest(request, async (userId, body) => {
    const key = request.headers.get("Idempotency-Key")?.trim();
    if (!key || key.length > 128) return batchResponse({ error: "A valid Idempotency-Key is required." }, 400);
    const result = await createBatch(userId, key, body.items);
    return batchResponse(result, result.replayed ? 200 : 202);
  }, "MULTI_SCAN_CREATE_LIMIT", true);
}
