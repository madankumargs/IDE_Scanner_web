import { batchRequest, batchResponse } from "@/lib/multiScan/http";
import { getBatch } from "@/lib/multiScan/repository";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return batchRequest(request, async userId => batchResponse(await getBatch(userId, (await params).id)));
}
