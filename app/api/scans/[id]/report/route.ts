import { legacyScanAccess, legacyScanHeaders } from "@/lib/legacyScanAccess";
import { NextResponse } from "next/server";
import { readAgentReport } from "@/lib/agentReports";
import { getJob } from "@/lib/jobs";
import { hasScannerService, scannerServiceRequest } from "@/lib/scannerService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await legacyScanAccess(request);
  if (denied) return denied;
  const response = await report((await context.params).id);
  response.headers.set("Cache-Control", legacyScanHeaders["Cache-Control"]);
  return response;
}

async function report(id: string) {
  if (id.startsWith("job_") && hasScannerService()) {
    try {
      return NextResponse.json(await scannerServiceRequest<Record<string, unknown>>(`/v1/reports/${encodeURIComponent(id)}`));
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Scan report is not ready" }, { status: 502 });
    }
  }
  const agentReport = await readAgentReport(id);
  if (agentReport) {
    return NextResponse.json(agentReport.report);
  }

  const job = getJob(id);
  if (!job) {
    return NextResponse.json({ error: "scan not found" }, { status: 404 });
  }
  if (!job.report) {
    return NextResponse.json({ error: "report is not ready" }, { status: 409 });
  }
  return NextResponse.json(job.report);
}
