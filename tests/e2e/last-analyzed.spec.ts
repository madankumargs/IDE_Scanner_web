import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

test("historical context retains strict policy and exact report sign-in destination", async ({ page }) => {
  const { stdout } = await promisify(execFile)(process.execPath,
    ["tests/fixtures/gate-history.mjs"], { timeout: 30_000 });
  const [normal, strict] = JSON.parse(stdout.trim().split("\n").at(-1)!);
  expect(normal).toMatchObject({ status: 200, body: {
    verdict: "unreviewed", decision: null, last_analyzed_status: "available",
    last_analyzed: { decision: null, stored_decision: "allow", registry: "vs-marketplace",
      target_platform: "linux-x64", assessment_current: false, applies_to_requested_version: false },
  } });
  expect(strict).toMatchObject({ status: 422, body: {
    verdict: "fail", last_analyzed: normal.body.last_analyzed,
  } });
  const report = normal.body.last_analyzed.report;
  expect(report).toBe("/extensions/publisher.tool/versions/1.0.0/scans/old-scan");
  await page.goto(report);
  await expect(page).toHaveURL(/\/account\?/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(report);
});
