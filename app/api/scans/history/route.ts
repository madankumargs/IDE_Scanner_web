import { legacyScanAccess, legacyScanHeaders } from "@/lib/legacyScanAccess";
import { NextResponse } from "next/server";
import { listAgentReportJobs } from "@/lib/agentReports";
import { listJobs } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await legacyScanAccess(request);
  if (denied) return denied;
  const scans = [
    ...listJobs(),
    ...(await listAgentReportJobs())
  ].sort((a, b) => b.createdAt - a.createdAt);
  return NextResponse.json({ scans }, { headers: legacyScanHeaders });
}
