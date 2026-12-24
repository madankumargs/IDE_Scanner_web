import "server-only";
import { NextResponse } from "next/server";
import { authenticated } from "@/lib/auth";
import { isAdminUser } from "@/lib/admin/access";

export const legacyScanHeaders = { "Cache-Control": "private, no-store" };

/** Legacy agent/service reports have no owner relation. Do not mistake sign-in
 *  for access to every report. Only configured bootstrap owners may read them;
 *  user-scoped scans are served by the separate Deep Scan ACL. */
export async function legacyScanAccess(request: Request) {
  const session = await authenticated(request).catch(() => null);
  if (!session?.user?.id) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers: legacyScanHeaders });
  if (!isAdminUser(session.user.id)) return NextResponse.json({ error: "Report is not available." }, { status: 404, headers: legacyScanHeaders });
  return null;
}
