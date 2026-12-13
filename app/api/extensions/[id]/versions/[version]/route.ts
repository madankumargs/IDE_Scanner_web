import { NextResponse } from "next/server";
import { requestScanEvidence } from "@/lib/requestScanEvidence";

const headers = { "Cache-Control": "private, no-store" };
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string; version: string }> }) {
  const { id, version } = await context.params;
  const read = await requestScanEvidence(request);
  if (!read) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  const product = await read(decodeURIComponent(id), decodeURIComponent(version));
  return product ? NextResponse.json(product, { headers }) : NextResponse.json({ error: "Version intelligence is not available yet." }, { status: 404, headers });
}
