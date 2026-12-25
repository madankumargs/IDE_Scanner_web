import { createHmac } from "node:crypto";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, ingestScanBundle, incompleteArtifactReason, d1, batch } = vi.hoisted(() => ({
  rpc: vi.fn(),
  ingestScanBundle: vi.fn(),
  incompleteArtifactReason: vi.fn(),
  d1: { available: vi.fn(), save: vi.fn(), fail: vi.fn() },
  batch: { db: vi.fn(), reconcile: vi.fn(), admit: vi.fn() },
}));

vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: batch.db }));
vi.mock("@/lib/multiScan/callbacks", () => ({ reconcileBatchJob: batch.reconcile }));
vi.mock("@/lib/multiScan/admission", () => ({ startBatchAdmission: batch.admit }));

vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: d1.available, saveCloudflareScanResult: d1.save, failCloudflareScan: d1.fail }));

vi.mock("@/lib/scanIngest", () => ({
  ingestScanBundle,
  incompleteArtifactReason,
}));

vi.mock("@/lib/supabase", () => ({
  serviceDb: () => ({
    from: (table: string) => {
      if (table !== "scan_jobs") throw new Error(`Unexpected table ${table}`);
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({
          data: {
            id: "550e8400-e29b-41d4-a716-446655440000",
            extension_id: "publisher.extension",
            version: "1.2.3",
          },
          error: null,
        }),
      };
      return query;
    },
    rpc,
  }),
}));

import { POST } from "./route";

const secret = "callback-secret";
const jobId = "550e8400-e29b-41d4-a716-446655440000";

function request(
  payload: unknown,
  options: { encoding?: string; signed?: boolean; raw?: Buffer; contentLength?: number } = {},
): Request {
  const body = options.raw || Buffer.from(JSON.stringify(payload));
  const headers = new Headers({
    "Content-Type": "application/json",
    "x-ide-scanner-signature": options.signed === false
      ? "invalid"
      : createHmac("sha256", secret).update(body).digest("hex"),
  });
  if (options.encoding) headers.set("content-encoding", options.encoding);
  if (options.contentLength !== undefined) headers.set("content-length", String(options.contentLength));
  return new Request("http://localhost/api/internal/scan-results", {
    method: "POST",
    headers,
    body: Uint8Array.from(body).buffer,
  });
}

describe("signed scan result callback", () => {
  beforeEach(() => {
    process.env.SCAN_CALLBACK_SECRET = secret;
    delete process.env.MULTI_SCAN_ENABLED;
    batch.db.mockReset().mockReturnValue({ fixture: true });
    batch.reconcile.mockReset();
    batch.admit.mockReset();
    rpc.mockReset();
    d1.available.mockReset().mockReturnValue(false);
    d1.save.mockReset();
    d1.fail.mockReset();
    ingestScanBundle.mockReset();
    incompleteArtifactReason.mockReset();
    incompleteArtifactReason.mockReturnValue(null);
    rpc.mockImplementation(async (name: string) => {
      if (name === "begin_scan_callback") return { data: "750e8400-e29b-41d4-a716-446655440000", error: null };
      if (name === "finish_scan_callback") return { data: "failed", error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
  });

  it("authenticates the exact compressed bytes before decoding", async () => {
    const raw = gzipSync(Buffer.from(JSON.stringify({ job_id: jobId, error: "worker stopped" })));
    const response = await POST(request(null, { encoding: "gzip", raw }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(1, "begin_scan_callback", expect.objectContaining({ p_job_id: jobId }));
    expect(rpc).toHaveBeenNthCalledWith(2, "finish_scan_callback", expect.objectContaining({
      p_result: "worker_failed",
      p_error: "worker stopped",
    }));
  });

  it("rejects unsigned, oversized, and unsupported payloads before database writes", async () => {
    expect((await POST(request({ job_id: jobId }, { signed: false }))).status).toBe(401);
    expect((await POST(request({ job_id: jobId }, { contentLength: 10 * 1024 * 1024 + 1 }))).status).toBe(413);
    expect((await POST(request({ job_id: jobId }, { encoding: "br" }))).status).toBe(415);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed worker fields before recording a receipt", async () => {
    expect((await POST(request(null))).status).toBe(400);
    expect((await POST(request(null, { raw: Buffer.from("{") }))).status).toBe(400);
    expect((await POST(request({ job_id: jobId, error: { message: "no" } }))).status).toBe(400);
    expect((await POST(request({ job_id: jobId }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("finalizes artifact acquisition failure in one database transaction", async () => {
    incompleteArtifactReason.mockReturnValue("Artifact download exceeded its limit.");
    const response = await POST(request({ job_id: jobId, bundle: { extensions: [{}] } }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(2, "finish_scan_callback", {
      p_job_id: jobId,
      p_receipt_id: "750e8400-e29b-41d4-a716-446655440000",
      p_result: "artifact_incomplete",
      p_error: "Artifact download exceeded its limit.",
    });
    expect(ingestScanBundle).not.toHaveBeenCalled();
  });

  it("binds successful publication to the callback receipt", async () => {
    const bundle = { extensions: [{ extension_id: "publisher.extension" }] };
    ingestScanBundle.mockResolvedValue("scan-1");
    const response = await POST(request({ job_id: jobId, bundle }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ scan_id: "scan-1" });
    expect(ingestScanBundle).toHaveBeenCalledWith(jobId, bundle, "750e8400-e29b-41d4-a716-446655440000");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("keeps transient storage failures retryable without terminalizing the job", async () => {
    ingestScanBundle.mockRejectedValue(new TypeError("fetch failed"));
    const response = await POST(request({ job_id: jobId, bundle: { extensions: [{}] } }));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("retries a transient Postgres statement timeout without terminalizing the job", async () => {
    ingestScanBundle.mockRejectedValue({
      code: "57014",
      message: "canceling statement due to statement timeout",
    });
    const response = await POST(request({ job_id: jobId, bundle: { extensions: [{}] } }));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("authenticates prepared attachment bytes before forwarding them to the D1 callback contract", async () => {
    const bundle = { extensions: [{ extension_id: "publisher.extension" }] };
    const attachment = { format: "fixture", compaction: "fixture", report: {}, previews: [] };
    const raw = gzipSync(Buffer.from(JSON.stringify({ job_id: jobId, bundle, prepared_report_objects: attachment })));
    d1.available.mockReturnValue(true);
    d1.save.mockResolvedValue("scan-d1");
    expect((await POST(request(null,{raw,encoding:"gzip",signed:false}))).status).toBe(401);
    expect(d1.save).not.toHaveBeenCalled();
    const response = await POST(request(null,{raw,encoding:"gzip"}));
    expect(response.status).toBe(200);
    expect(d1.save).toHaveBeenCalledWith(jobId,bundle,attachment);
    expect(await response.json()).toEqual({scan_id:"scan-d1"});
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not terminalize a prepared storage failure", async () => {
    d1.available.mockReturnValue(true);
    d1.save.mockRejectedValue(Object.assign(new Error("Prepared report object storage is temporarily unavailable."),{status:503}));
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]},prepared_report_objects:{}}));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(d1.fail).not.toHaveBeenCalled();
  });

  it("stops explicit D1 storage capacity before terminal rejection, preserving the original signed bundle for replay", async () => {
    d1.available.mockReturnValue(true);
    const bundle = { extensions: [{ extension_id: "publisher.extension", version: "1.2.3" }] };
    const raw = gzipSync(Buffer.from(JSON.stringify({ job_id: jobId, bundle })));
    d1.save.mockRejectedValueOnce(new Error("Cloudflare D1_ERROR: Exceeded maximum DB size; private provider SQL and token"));
    const denied = await POST(request(null, { encoding: "gzip", raw }));
    expect(denied.status).toBe(507);
    expect(denied.headers.has("retry-after")).toBe(false);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    const body = await denied.json();
    expect(body).toMatchObject({ code: "scan_storage_capacity_exceeded", error: expect.stringContaining("Preserve the callback") });
    expect(JSON.stringify(body)).not.toContain("private provider");
    expect(d1.fail).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(d1.save).toHaveBeenCalledTimes(1);

    // Operator replay after capacity recovery retains the same exact signed
    // payload rather than inventing a new job or terminalizing this report.
    d1.save.mockResolvedValueOnce("recovered-scan");
    const replay = await POST(request(null, { encoding: "gzip", raw }));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ scan_id: "recovered-scan" });
    expect(d1.save).toHaveBeenNthCalledWith(2, jobId, bundle);
    expect(d1.fail).not.toHaveBeenCalled();
  });

  it.each([
    ["Free tier daily row reads limit reached", "daily_read_quota"],
    ["Free tier daily row writes limit reached", "daily_write_quota"],
  ])("defers explicit D1 daily quota without marking the report rejected: %s", async (message, code) => {
    d1.available.mockReturnValue(true);
    d1.save.mockRejectedValue(new Error("D1_ERROR", { cause: new Error(message + "; private SQL") }));
    const response = await POST(request({ job_id: jobId, bundle: { extensions: [{}] } }));
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThanOrEqual(60);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body=await response.json();
    expect(body).toMatchObject({ code });
    expect(JSON.stringify(body)).not.toContain("private SQL");
    expect(d1.fail).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not repeat a worker-failure state write after explicit D1 capacity rejection", async () => {
    d1.available.mockReturnValue(true);
    d1.fail.mockRejectedValue(new Error("SQLITE_FULL"));
    const response=await POST(request({ job_id:jobId,error:"worker stopped" }));
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({code:"scan_storage_capacity_exceeded"});
    expect(d1.fail).toHaveBeenCalledTimes(1);
    expect(d1.save).not.toHaveBeenCalled();
  });

  it("does not claim semantic rejection succeeded when its state write hits capacity", async () => {
    d1.available.mockReturnValue(true);
    d1.save.mockRejectedValue(new Error("canonical identity mismatch"));
    d1.fail.mockRejectedValue(new Error("D1_ERROR: Exceeded maximum DB size"));
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({code:"scan_storage_capacity_exceeded"});
    expect(d1.fail).toHaveBeenCalledTimes(1);
    expect(d1.fail).toHaveBeenCalledWith(jobId,"canonical identity mismatch");
  });

  it("preserves a committed result when batch reconciliation hits storage capacity", async () => {
    d1.available.mockReturnValue(true);
    process.env.MULTI_SCAN_ENABLED="true";
    d1.save.mockResolvedValue("scan-committed");
    batch.reconcile.mockRejectedValueOnce(new Error("D1_ERROR: Exceeded maximum DB size; private provider"));
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(507);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(await response.json()).toMatchObject({code:"scan_storage_capacity_exceeded",callback_state:"result_saved",error:expect.stringContaining("result was saved or already existed")});
    expect(d1.save).toHaveBeenCalledTimes(1);
    expect(d1.fail).not.toHaveBeenCalled();
    expect(batch.reconcile).toHaveBeenCalledTimes(1);
    expect(batch.admit).not.toHaveBeenCalled();
  });

  it("defers a recorded result's batch reconciliation on daily quota without rejecting the report", async () => {
    d1.available.mockReturnValue(true);
    process.env.MULTI_SCAN_ENABLED="true";
    d1.save.mockResolvedValue("scan-committed");
    batch.reconcile.mockResolvedValue(true);
    batch.admit.mockRejectedValue(new Error("Free tier daily row writes limit reached"));
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThanOrEqual(60);
    expect(await response.json()).toMatchObject({code:"daily_write_quota",callback_state:"result_saved"});
    expect(d1.fail).not.toHaveBeenCalled();
  });

  it.each([
    ["bare provider error", new Error("D1_ERROR")],
    ["provider prefix", new Error("D1_ERROR: private provider SQL")],
    ["numeric code only", { code: 7500 }],
    ["string numeric code", { code: "7500", message: "private provider SQL" }],
    ["raw numeric provider code", 7500],
    ["wrapped provider message", new Error("storage wrapper", { cause: new Error("D1_EXEC_ERROR: private provider SQL") })],
    ["wrapped numeric-only code", new Error("storage wrapper", { cause: { cause: { code: 7500 } } })],
  ])("preserves a valid D1 callback on unclassified provider provenance (%s)", async (_name, error) => {
    d1.available.mockReturnValue(true);
    d1.save.mockRejectedValue(error);
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body=await response.json();
    expect(body).toEqual({code:"scan_queue_unavailable",error:"Scan result storage is temporarily unavailable. Retry this callback."});
    expect(JSON.stringify(body)).not.toContain("private provider");
    expect(d1.save).toHaveBeenCalledTimes(1);
    expect(d1.fail).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not reinterpret a semantic advisory message containing D1_ERROR or 7500 as a provider failure", async () => {
    d1.available.mockReturnValue(true);
    const detail="Invalid dependency advisory fixture D1_ERROR and reference code 7500; cites SQLITE_FULL and exceeded maximum DB size";
    d1.save.mockRejectedValue(new Error(detail));
    d1.fail.mockResolvedValue(undefined);
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(422);
    expect(d1.fail).toHaveBeenCalledTimes(1);
    expect(d1.fail).toHaveBeenCalledWith(jobId,detail);
  });

  it("preserves the committed callback when reconciliation has unclassified nested D1 provenance", async()=>{
    d1.available.mockReturnValue(true);
    process.env.MULTI_SCAN_ENABLED="true";
    d1.save.mockResolvedValue("scan-committed");
    batch.reconcile.mockRejectedValue(new Error("wrapper",{cause:{code:7500}}));
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({code:"scan_queue_unavailable",callback_state:"result_saved"});
    expect(d1.fail).not.toHaveBeenCalled();
  });

  it("does not claim durable failure state when callback processing may be a no-op",async()=>{
    d1.available.mockReturnValue(true);
    process.env.MULTI_SCAN_ENABLED="true";
    d1.fail.mockResolvedValue(undefined);
    batch.reconcile.mockRejectedValue(new Error("SQLITE_FULL"));
    const response=await POST(request({job_id:jobId,error:"stale worker"}));
    expect(response.status).toBe(507);
    const body=await response.json();
    expect(body).toMatchObject({code:"scan_storage_capacity_exceeded",callback_state:"processing_completed",error:expect.stringContaining("callback processing completed")});
    expect(body.error).not.toContain("result was saved");
    expect(d1.fail).toHaveBeenCalledTimes(1);
    expect(d1.save).not.toHaveBeenCalled();
  });

  it("reports an existing idempotent saved result separately and preserves its original scan identity on replay",async()=>{
    d1.available.mockReturnValue(true);
    process.env.MULTI_SCAN_ENABLED="true";
    const original={job_id:jobId,bundle:{extensions:[{}]}};
    // The storage helper returns the existing scan_id for an exact job retry.
    // Reconciliation may be pending; this test does not assert event replay.
    d1.save.mockResolvedValue("existing-scan");
    batch.reconcile.mockRejectedValueOnce(new Error("SQLITE_FULL")).mockResolvedValueOnce(false);
    const deferred=await POST(request(original));
    expect(deferred.status).toBe(507);
    expect(await deferred.json()).toMatchObject({callback_state:"result_saved"});
    const replay=await POST(request(original));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({scan_id:"existing-scan"});
    expect(d1.fail).not.toHaveBeenCalled();
  });

  it("keeps genuinely permanent D1 ingestion rejection terminal when the failure can be recorded", async () => {
    d1.available.mockReturnValue(true);
    d1.save.mockRejectedValue(new Error("canonical identity mismatch"));
    d1.fail.mockResolvedValue(undefined);
    const response=await POST(request({job_id:jobId,bundle:{extensions:[{}]}}));
    expect(response.status).toBe(422);
    expect(d1.fail).toHaveBeenCalledExactlyOnceWith(jobId,"canonical identity mismatch");
  });

  it("atomically records a permanent ingestion rejection", async () => {
    ingestScanBundle.mockRejectedValue(new Error("canonical identity mismatch"));
    const response = await POST(request({ job_id: jobId, bundle: { extensions: [{}] } }));
    expect(response.status).toBe(422);
    expect(rpc).toHaveBeenNthCalledWith(2, "finish_scan_callback", {
      p_job_id: jobId,
      p_receipt_id: "750e8400-e29b-41d4-a716-446655440000",
      p_result: "callback_rejected",
      p_error: "canonical identity mismatch",
    });
  });
});
