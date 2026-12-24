import { requestScanEvidence } from "@/lib/requestScanEvidence";
import { NextResponse } from "next/server";
import { serverDb } from "@/lib/supabaseServer";
import { cloudflarePrivateAvailable, getCloudflareSourcePreview } from "@/lib/cloudflareDeepScan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const MAX_PREVIEW_BYTES = 200 * 1024;
const TEXT_FILE = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|txt|html?|css|scss|xml|toml|ini|properties)$/i;

export async function GET(request: Request, context: { params: Promise<{ id: string; version: string }> }) {
  const read = await requestScanEvidence(request);
  if (!read) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  const response = await preview(request, context, read);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function preview(request: Request, context: { params: Promise<{ id: string; version: string }> }, read: NonNullable<Awaited<ReturnType<typeof requestScanEvidence>>>) {
  const path = new URL(request.url).searchParams.get("path") || "";
  const requestedScanId = new URL(request.url).searchParams.get("scan") || "";
  const { id, version } = await context.params;
  if (!path || path.length > 300 || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..") || !TEXT_FILE.test(path)) return NextResponse.json({ error: "This path cannot be previewed safely." }, { status: 400 });
  const extensionId = decodeURIComponent(id);
  const releaseVersion = decodeURIComponent(version);
  // Both storage providers must use the already-authorized exact scan ID.
  const product = await read(extensionId, releaseVersion, requestedScanId || undefined);
  const authorizedScan = product?.scan as Record<string, unknown> | undefined;
  if (!authorizedScan?.id) return NextResponse.json({ error: "This report is not available." }, { status: 404 });
  const authorizedId = String(authorizedScan.id);
  const authorizedDigest = String(authorizedScan.artifact_sha256 || "");
  if (!/^[a-f0-9]{64}$/i.test(authorizedDigest)) return NextResponse.json({ error: "This report artifact identity cannot be verified." }, { status: 404 });
  if (requestedScanId && requestedScanId !== authorizedId) return NextResponse.json({ error: "This report is not available." }, { status: 404 });
  if (cloudflarePrivateAvailable()) {
    const preview = await getCloudflareSourcePreview(extensionId, releaseVersion, authorizedId, path, authorizedDigest);
    if (!preview) return NextResponse.json({ error: "No stored source snapshot exists for this exact artifact. Re-scan this version to capture a verified preview." }, { status: 404 });
    if (Buffer.byteLength(String(preview.content)) > MAX_PREVIEW_BYTES) return NextResponse.json({ error: "This source preview exceeds the display limit." }, { status: 422 });
    return NextResponse.json({ path, content: preview.content, content_sha256: String(preview.content_sha256 || "recorded in report"), truncated: Boolean(preview.truncated), source: "cloudflare-d1" });
  }
  // Use the request-bound client: public reports remain public through RLS,
  // while an authenticated owner can also read the exact private report they
  // just created. The old anonymous client made every private README fail.
  const db = await serverDb();
  const { data: scan } = await db.from("scans").select("id,canonical_report")
    .eq("extension_id", extensionId).eq("version", releaseVersion).eq("id", authorizedId).eq("artifact_sha256", authorizedDigest).maybeSingle();
  if (!scan) return NextResponse.json({ error: "This report is not available." }, { status: 404 });
  const { data: preview } = await db.from("artifact_file_previews").select("content,content_sha256,byte_length,truncated").eq("scan_id", scan.id).eq("path", path).maybeSingle();
  if (preview) {
    if (Number(preview.byte_length) > MAX_PREVIEW_BYTES) return NextResponse.json({ error: "This source preview exceeds the display limit." }, { status: 422 });
    return NextResponse.json({ path, content: preview.content, content_sha256: preview.content_sha256, truncated: preview.truncated });
  }
  // Reports created before the preview table existed can still retain the
  // hash-recorded snapshot inside their canonical scanner bundle. It is the
  // same artifact evidence, never a freshly downloaded registry file.
  const report = scan.canonical_report && typeof scan.canonical_report === "object" ? scan.canonical_report as Record<string, unknown> : {};
  const extensions = report.extensions;
  const details = Array.isArray(extensions) ? extensions : extensions && typeof extensions === "object" ? Object.values(extensions) : [];
  const requestedId = extensionId;
  const detail = details.find((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && (value.extension_id === requestedId || (value.artifact_identity && typeof value.artifact_identity === "object" && (value.artifact_identity as Record<string, unknown>).extension_id === requestedId))) || {};
  const inventory = detail.artifact_inventory && typeof detail.artifact_inventory === "object" ? detail.artifact_inventory as Record<string, unknown> : {};
  const snapshots = Array.isArray(inventory.source_previews) ? inventory.source_previews : [];
  const snapshot = snapshots.find((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && value.path === path);
  if (!snapshot || typeof snapshot.content !== "string") return NextResponse.json({ error: "No stored source snapshot exists for this exact artifact. Re-scan this version to capture a verified preview." }, { status: 404 });
  if (Buffer.byteLength(snapshot.content) > MAX_PREVIEW_BYTES) return NextResponse.json({ error: "This source preview exceeds the display limit." }, { status: 422 });
  return NextResponse.json({ path, content: snapshot.content, content_sha256: String(snapshot.content_sha256 || "recorded in report"), truncated: Boolean(snapshot.truncated), source: "canonical-report" });
}
