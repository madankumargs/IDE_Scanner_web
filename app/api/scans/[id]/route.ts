import { legacyScanAccess, legacyScanHeaders } from "@/lib/legacyScanAccess";
import { NextResponse } from "next/server";
import { agentReportToJob, readAgentReport } from "@/lib/agentReports";
import { getJob, publicJob } from "@/lib/jobs";
import { hasScannerService, scannerServiceRequest } from "@/lib/scannerService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await legacyScanAccess(request);
  if (denied) return denied;
  const response = await getLegacyJob((await context.params).id);
  response.headers.set("Cache-Control", legacyScanHeaders["Cache-Control"]);
  return response;
}

async function getLegacyJob(id: string) {
  if (id.startsWith("job_") && hasScannerService()) {
    try {
      const job = await scannerServiceRequest<Record<string, unknown>>(`/v1/jobs/${encodeURIComponent(id)}`);
      return NextResponse.json({ ...job, analysis_level: "deep" });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Scan job failed" }, { status: 502 });
    }
  }
  const agentReport = await readAgentReport(id);
  if (agentReport) {
    return NextResponse.json(agentReportToJob(agentReport));
  }

  const job = getJob(id);
  if (!job) {
    return NextResponse.json({ error: "scan not found" }, { status: 404 });
  }
  return NextResponse.json(publicJob(job));
}
