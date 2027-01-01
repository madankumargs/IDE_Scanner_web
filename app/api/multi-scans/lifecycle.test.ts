import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createSession } from "@/lib/cloudflarePrivate";
import { testDatabase } from "@/lib/multiScan/testDatabase";
import { POST as claim } from "../internal/scan-jobs/claim/route";
import { POST as callback } from "../internal/scan-results/route";
import { POST as create } from "./route";
import { GET as detail } from "./[id]/route";
import { POST as retry } from "./[id]/items/[itemId]/retry/route";
import { GET as usage } from "./usage/route";

const worker = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => worker }));

const origin = "https://workspace.test";
const url = origin + "/api/multi-scans";
const callbackKey = "local-callback-only";
const runnerKey = "local-runner-only";
const releases = [
  { extension_id: "EditorConfig.EditorConfig", version: "0.18.2" },
  { extension_id: "oderwat.indent-rainbow", version: "8.4.0" },
  { extension_id: "usernamehw.errorlens", version: "3.30.0" },
  { extension_id: "formulahendry.auto-rename-tag", version: "0.1.10" },
];

afterEach(() => { vi.unstubAllGlobals(); });

it("runs four releases through two slots and retries only the failed item without a second charge", async () => {
  const { binding } = testDatabase();
  const limiter = { limit: async () => ({ success: true }) };
  worker.env = {
    ABSCISSA_SCAN_DATA: binding, MULTI_SCAN_ENABLED: "true",
    MULTI_SCAN_CREATE_LIMIT: limiter, MULTI_SCAN_RETRY_LIMIT: limiter,
    GITHUB_ACTIONS_TOKEN: "local-only", GITHUB_REPO_OWNER: "test", GITHUB_SCANNER_REPO: "scanner",
    SCAN_RUNNER_SECRET: runnerKey, SCAN_CALLBACK_SECRET: callbackKey,
  };
  // Only registry and workflow HTTP traffic leave the route handlers. Keep both local.
  const jobs: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    if (input.startsWith("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?")) {
      const id = request.filters[0].criteria[0].value;
      const release = releases.find(item => item.extension_id.toLowerCase() === id);
      if (!release) throw new Error("Unexpected registry lookup");
      const [publisherName, extensionName] = release.extension_id.split(".");
      return Response.json({ results: [{ extensions: [{
        publisher: { publisherName }, extensionName,
        versions: [{ version: release.version, files: [{ assetType: "Microsoft.VisualStudio.Code.Manifest" }] }],
      }] }] });
    }
    if (input === "https://api.github.com/repos/test/scanner/actions/workflows/deep-scan.yml/dispatches") {
      jobs.push(request.inputs.job_id);
      return Response.json({ workflow_run_id: jobs.length });
    }
    throw new Error("Unexpected outbound request");
  });

  const cookie = "gr_session=" + await createSession("alice");
  const headers = { cookie, origin, "X-Expected-User": "alice", "Content-Type": "application/json", "Idempotency-Key": "four-releases" };
  const response = await create(new Request(url, {
    method: "POST", headers, body: JSON.stringify({ items: releases }),
  }));
  expect(response.status).toBe(202);
  const { id, items } = await response.json();
  expect(items).toMatchObject([
    { ...releases[0], status: "dispatched" }, { ...releases[1], status: "dispatched" },
    { ...releases[2], status: "queued" }, { ...releases[3], status: "queued" },
  ]);
  expect(jobs).toHaveLength(2);
  const read = async () => {
    const result = await detail(new Request(url + "/" + id, { headers }), { params: Promise.resolve({ id }) });
    expect(result.status).toBe(200);
    return result.json();
  };

  // The local runner claims exactly the job sent to GitHub. Its analysis payload is synthetic.
  async function finish(jobIndex: number, releaseIndex: number, fails = false) {
    const job_id = jobs[jobIndex];
    const release = releases[releaseIndex];
    const claimed = await claim(new Request(origin + "/api/internal/scan-jobs/claim", {
      method: "POST", headers: { authorization: "Bearer " + runnerKey },
      body: JSON.stringify({ job_id, github_sha: "a".repeat(40) }),
    }));
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ id: job_id, ...release });
    const payload = fails ? { error: "Transient runner failure" } : { bundle: { extensions: [{
      ...release, artifact_sha256: String(releaseIndex).repeat(64), analysis_status: "complete",
      analysis_coverage: { status: "complete", required_providers_complete: true, executable_file_coverage_percent: 100 },
    }] } };
    const body = JSON.stringify({ job_id, ...payload });
    const signature = createHmac("sha256", callbackKey).update(body).digest("hex");
    const result = await callback(new Request(origin + "/api/internal/scan-results", {
      method: "POST", body, headers: { "x-ide-scanner-signature": signature },
    }));
    expect(result.status).toBe(200);
    return (await result.json()).scan_id;
  }

  await finish(1, 1, true);
  expect(jobs).toHaveLength(3);
  expect(await read()).toMatchObject({ status: "running", failed_items: 1, items: [
    { status: "dispatched" }, { status: "failed", can_retry: true }, { status: "dispatched" }, { status: "queued" },
  ] });
  const third = await finish(2, 2);
  expect(jobs).toHaveLength(4);
  const first = await finish(0, 0);
  const fourth = await finish(3, 3);
  expect(await read()).toMatchObject({ status: "partial", completed_items: 3, failed_items: 1 });

  const itemId = items[1].id;
  const retried = await retry(new Request(url + "/" + id + "/items/" + itemId + "/retry", {
    method: "POST", headers, body: JSON.stringify({ attempt_number: 1 }),
  }), { params: Promise.resolve({ id, itemId }) });
  expect(retried.status).toBe(202);
  expect(jobs).toHaveLength(5);
  const second = await finish(4, 1);
  const scanIds = [first, second, third, fourth];
  expect(new Set(scanIds).size).toBe(4);
  expect(await read()).toMatchObject({
    status: "completed", completed_items: 4, failed_items: 0, incomplete_items: 0,
    items: releases.map((release, index) => ({
      ...release, attempt_count: index === 1 ? 2 : 1, scan_id: scanIds[index], can_retry: false,
      report_url: `/extensions/${release.extension_id}/versions/${release.version}/scans/${scanIds[index]}`,
    })),
  });
  expect(await (await usage(new Request(url + "/usage", { headers }))).json()).toMatchObject({ used: 1 });
});
