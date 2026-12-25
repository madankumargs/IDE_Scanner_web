import { expect, test } from "@playwright/test";

// Supply a verified public fixture on the test deployment. The requested
// version must be absent from the same active publication.
const extension = process.env.E2E_HISTORY_EXTENSION;
const missing = process.env.E2E_HISTORY_MISSING_VERSION;
const scanId = process.env.E2E_HISTORY_SCAN_ID;
const historicalVersion = process.env.E2E_HISTORY_VERSION;

test("historical context leaves exact gate policy unchanged and links to the exact report or its sign-in destination", async ({ request, page }) => {
  test.skip(!extension || !missing || !scanId || !historicalVersion, "Requires a verified public publication fixture.");
  const query = new URLSearchParams({ extension: extension!, version: missing! });
  const response = await request.get(`/api/gate?${query}`);
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ verdict: "unreviewed", decision: null, report: null, last_analyzed_status: "available",
    last_analyzed: { scan_id: scanId, version: historicalVersion, applies_to_requested_version: false } });
  query.set("fail-on", "unreviewed");
  const strict = await request.get(`/api/gate?${query}`);
  expect(strict.status()).toBe(422);
  expect(await strict.json()).toMatchObject({ verdict: "fail", decision: null, last_analyzed: body.last_analyzed });
  const report = body.last_analyzed.report as string;
  await page.goto(report);
  const url = new URL(page.url());
  if (url.pathname === "/account") {
    expect(url.searchParams.get("next")).toBe(report);
  } else {
    // Already published evidence can be readable without a session.
    expect(url.pathname).toBe(report);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(historicalVersion!);
    const comparison = await page.locator("a[href*='toScanId=']").first().getAttribute("href");
    expect(new URL(comparison!, url.origin).searchParams.get("toScanId")).toBe(scanId);
  }
});
