import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const d1 = vi.hoisted(() => ({ available: vi.fn(), claim: vi.fn() }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: d1.available, claimCloudflareJob: d1.claim }));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => ({ rpc }) }));
import { POST } from "./route";

const githubSha = "a".repeat(40);
function request(secret = "runner-secret", body: Record<string, unknown> = { runner_id: "github-actions-1", github_sha: githubSha }) {
  return new Request("http://localhost/api/internal/scan-jobs/claim", { method: "POST", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

describe("scan claim endpoint", () => {
  beforeEach(() => { process.env.SCAN_RUNNER_SECRET = "runner-secret"; rpc.mockReset(); d1.available.mockReturnValue(false); d1.claim.mockReset(); });

  it("stops a capacity failure with nonretryable HTTP 507 and no raw error data", async () => {
    d1.available.mockReturnValue(true);
    d1.claim.mockRejectedValue(Object.assign(new Error("D1_ERROR: Exceeded maximum DB size; private SQL or credential"), { code: 7500 }));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await POST(request());
      expect(response.status).toBe(507);
      expect(response.headers.has("Retry-After")).toBe(false);
      expect(await response.json()).toEqual({ error: "Scan storage is at capacity; operator intervention is required.", code: "scan_storage_capacity_exceeded" });
      expect(log).toHaveBeenCalledWith("Cloudflare scan claim failed: storage_capacity");
      expect(JSON.stringify(log.mock.calls)).not.toContain("credential");
      expect(d1.claim).toHaveBeenCalledTimes(1);
      expect(rpc).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it.each([
    ["Free tier daily row reads limit reached [code: 7500]", "daily_read_quota"],
    ["Free tier daily row writes limit reached [code: 7500]", "daily_write_quota"],
  ])("only defers an explicit temporary quota: %s", async (message, code) => {
    d1.available.mockReturnValue(true);
    d1.claim.mockRejectedValue(new Error("D1_ERROR", { cause: new Error(message) }));
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(60);
    expect((await response.json()).code).toBe(code);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps ambiguous code 7500 and ordinary provider failures retryable without leaking details", async () => {
    d1.available.mockReturnValue(true);
    d1.claim.mockRejectedValue({ code: 7500, message: "Unclassified request failure: private SQL" });
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(response.headers.has("Retry-After")).toBe(false);
    expect(await response.json()).toMatchObject({ code: "scan_queue_unavailable" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects invalid runner credentials", async () => {
    expect((await POST(request("wrong"))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 204 when the queue is empty", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect((await POST(request())).status).toBe(204);
  });

  it("returns only the claimed artifact contract", async () => {
    rpc.mockResolvedValue({ data: { id: "job-1", extension_id: "publisher.extension", version: "1.2.3", target_platform: "darwin-x64", expected_scanner_build: githubSha }, error: null });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "job-1", extension_id: "publisher.extension", version: "1.2.3", target_platform: "darwin-x64" });
    expect(rpc).toHaveBeenCalledWith("claim_deep_scan_job", { p_runner_id: "github-actions-1", p_scanner_build: githubSha, p_job_id: null, p_github_run_id: null });
  });

  it.each(["public_intelligence", "benchmark", "user_request", "guest_trial", "team_badge"])("returns server-bound D1 scan purpose %s", async (purpose) => {
    d1.available.mockReturnValue(true);
    d1.claim.mockResolvedValue({ id: "job-1", extension_id: "publisher.extension", version: "1.2.3", scan_purpose: purpose, target_platform: "universal" });
    const response = await POST(request("runner-secret", { runner_id: "github-actions", github_sha: githubSha, scan_purpose: "public_intelligence" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ scan_purpose: purpose });
    expect(d1.claim).toHaveBeenCalledWith({ runnerId: "github-actions", jobId: null, githubRunId: null, githubSha });
  });

  it("keeps unknown and missing purposes absent, including legacy responses", async () => {
    d1.available.mockReturnValue(true);
    d1.claim.mockResolvedValue({ id: "job-1", extension_id: "publisher.extension", version: "1.2.3", scan_purpose: "unknown" });
    const response = await POST(request("runner-secret", { runner_id: "github-actions", github_sha: githubSha, scan_purpose: "benchmark" }));
    expect(await response.json()).not.toHaveProperty("scan_purpose");
    d1.available.mockReturnValue(false);
    rpc.mockResolvedValue({ data: { id: "job-2", extension_id: "publisher.extension", version: "1.2.3", expected_scanner_build: githubSha }, error: null });
    expect(await (await POST(request())).json()).not.toHaveProperty("scan_purpose");
  });

  it("claims an explicitly dispatched job and records its GitHub run", async () => {
    rpc.mockResolvedValue({ data: { id: "550e8400-e29b-41d4-a716-446655440000", extension_id: "publisher.extension", version: "1.2.3", expected_scanner_build: githubSha }, error: null });
    const response = await POST(request("runner-secret", { runner_id: "github-actions-42", job_id: "550e8400-e29b-41d4-a716-446655440000", github_run_id: "42", github_sha: githubSha }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("claim_deep_scan_job", { p_runner_id: "github-actions-42", p_scanner_build: githubSha, p_job_id: "550e8400-e29b-41d4-a716-446655440000", p_github_run_id: 42 });
  });

  it("accepts the prefixed IDs used by staged publication jobs", async () => {
    const jobId = "candidate-550e8400-e29b-41d4-a716-446655440000";
    rpc.mockResolvedValue({ data: { id: jobId, extension_id: "publisher.extension", version: "1.2.3", expected_scanner_build: githubSha }, error: null });
    const response = await POST(request("runner-secret", { runner_id: "github-actions-42", job_id: jobId, github_run_id: "42", github_sha: githubSha }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("claim_deep_scan_job", { p_runner_id: "github-actions-42", p_scanner_build: githubSha, p_job_id: jobId, p_github_run_id: 42 });
  });

  it("rejects a worker whose build differs from the job binding", async () => {
    rpc.mockResolvedValue({ data: { id: "job-1", extension_id: "publisher.extension", version: "1.2.3", expected_scanner_build: "b".repeat(40) }, error: null });
    expect((await POST(request())).status).toBe(409);
  });

  it("rejects malformed job and run identities", async () => {
    expect((await POST(request("runner-secret", { runner_id: "github-actions", job_id: "not-a-uuid", github_sha: githubSha }))).status).toBe(400);
    expect((await POST(request("runner-secret", { runner_id: "github-actions", github_run_id: -1, github_sha: githubSha }))).status).toBe(400);
    expect((await POST(request("runner-secret", { runner_id: "github-actions", github_sha: "self-asserted" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});
