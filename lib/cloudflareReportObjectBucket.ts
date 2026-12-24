import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { runtimeEnv } from "./runtimeEnv";

export type ReportObject = { size: number; arrayBuffer(): Promise<ArrayBuffer> };
export type ReportObjectBucket = {
  get(key: string): Promise<ReportObject | null>;
  put(key: string, body: Uint8Array): Promise<unknown>;
};

// Reads remain enabled whenever the private binding is installed; disabling
// new writes must not strand previously committed object-pointer reports.
export function reportObjectBucket(): ReportObjectBucket | undefined {
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    const candidate = env.ABSCISSA_REPORT_OBJECTS as ReportObjectBucket | undefined;
    if (candidate && typeof candidate.get === "function" && typeof candidate.put === "function") return candidate;
  } catch { /* The local Node environment has no Worker binding. */ }
  return undefined;
}

export function writableReportObjectBucket(): ReportObjectBucket | undefined {
  if (runtimeEnv("ABSCISSA_REPORT_OBJECT_WRITES") !== "1") return undefined;
  const bucket = reportObjectBucket();
  if (!bucket) throw new Error("Report object writes are enabled but private object storage is not configured.");
  return bucket;
}
