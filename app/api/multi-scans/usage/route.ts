import { batchRequest, batchResponse } from "@/lib/multiScan/http";
import { getUsage } from "@/lib/multiScan/repository";

export async function GET(request: Request) {
  return batchRequest(request, async userId => batchResponse({ ...await getUsage(userId), user_id: userId }));
}
