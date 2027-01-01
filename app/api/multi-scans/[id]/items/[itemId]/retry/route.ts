import { MAX_ATTEMPTS } from "@/lib/multiScan/config";
import { batchRequest, batchResponse } from "@/lib/multiScan/http";
import { retryItem } from "@/lib/multiScan/repository";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  return batchRequest(request, async (userId, body) => {
    const attempt = body.attempt_number;
    if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 1 || attempt > MAX_ATTEMPTS) {
      return batchResponse({ error: "A valid attempt_number is required." }, 400);
    }
    const { id, itemId } = await params;
    return batchResponse(await retryItem(userId, id, itemId, attempt), 202);
  }, "MULTI_SCAN_RETRY_LIMIT", true);
}
