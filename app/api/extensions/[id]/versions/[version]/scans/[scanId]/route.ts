import { NextResponse } from "next/server";
import { requestScanEvidence } from "@/lib/requestScanEvidence";

const headers = { "Cache-Control": "private, no-store" };
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string; version: string; scanId: string }> }) {
  const route = await context.params;
  const read = await requestScanEvidence(request);
  if (!read) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  const product = await read(decodeURIComponent(route.id), decodeURIComponent(route.version), decodeURIComponent(route.scanId));
  return product ? NextResponse.json(product, { headers }) : NextResponse.json({ error: "That immutable scan does not belong to this exact artifact." }, { status: 404, headers });
}
