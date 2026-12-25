import { expect, test } from "@playwright/test";
import { comparisonHref, comparisonFromSummary, type ComparisonSelection } from "../../lib/extensionCompare";

const pins: ComparisonSelection[] = ["one", "two", "three"].map((name, i) => ({
  id: `example.${name}`, version: "1.0.0", scanId: `scan-${i + 1}`,
  sha256: String(i + 1).repeat(64), registry: "vs-marketplace",
}));

function result(pin: ComparisonSelection) {
  return comparisonFromSummary({
    extension: { id: pin.id, registry: pin.registry, display_name: pin.id, publisher: "Example", publisher_verified: true, latest_version: "2.0.0" },
    version: { version: pin.version },
    scan: { id: pin.scanId, extension_id: pin.id, version: pin.version, artifact_sha256: pin.sha256,
      artifact_identity: { registry: pin.registry }, analysis_status: "complete", coverage_percent: 75,
      analysis_coverage: { required_providers_complete: false }, decision: "review", assessment_current: false,
      report_notice: { state: "corrected", public_note: "Assessment corrected" },
      capability_assessment: { matched: ["outbound_network"] } },
  }, pin.id, pin.version, pin)!;
}

for (const count of [2, 3]) {
  test(`public comparison restores ${count} pinned columns on mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/public/extension-compare?*", async route => {
      const q = new URL(route.request().url()).searchParams;
      const pin = pins.find(p => p.id === q.get("id") && p.version === q.get("version") &&
        p.scanId === q.get("scanId") && p.sha256 === q.get("sha256") && p.registry === q.get("registry"));
      await route.fulfill(pin ? { json: { items: [result(pin)] } } : { status: 404, json: { error: "Unavailable" } });
    });
    await page.goto(comparisonHref(pins.slice(0, count)));
    await expect(page.getByRole("article")).toHaveCount(count);
    await expect(page.getByText("Assessment corrected")).toHaveCount(count);
    await expect(page.getByText("Incomplete", { exact: true })).toHaveCount(count);
    await expect(page.getByText("Unknown", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Newer release listed: 2.0.0")).toHaveCount(count);
    await page.reload();
    await expect(page.getByRole("article")).toHaveCount(count);
    await expect(page.getByRole("link", { name: "Open exact scan (sign-in required)" })).toHaveCount(count);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("a missing pinned scan can be retried independently", async ({ page }) => {
  let missing = true;
  let otherRequests = 0;
  await page.route("**/api/public/extension-compare?*", async route => {
    const id = new URL(route.request().url()).searchParams.get("id");
    const pin = pins.find(p => p.id === id)!;
    if (id === pins[1].id) otherRequests++;
    if (id === pins[0].id && missing) await route.fulfill({ status: 404, json: { error: "Unavailable" } });
    else await route.fulfill({ json: { items: [result(pin)] } });
  });
  await page.goto(comparisonHref(pins.slice(0, 2)));
  await expect(page.getByRole("article").getByRole("alert")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open exact scan (sign-in required)" })).toHaveCount(1);
  // Strict Mode can repeat initial reads. Keep the scan unavailable until Retry.
  const beforeRetry = otherRequests;
  missing = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("link", { name: "Open exact scan (sign-in required)" })).toHaveCount(2);
  expect(otherRequests).toBe(beforeRetry);
});

test("opening a public comparison scan returns through sign-in to the exact scan", async ({ page }) => {
  await page.route("**/api/public/extension-compare?*", async route => {
    const id = new URL(route.request().url()).searchParams.get("id");
    await route.fulfill({ json: { items: [result(pins.find(pin => pin.id === id)!)] } });
  });
  await page.goto(comparisonHref(pins.slice(0, 2)));
  await page.getByRole("link", { name: "Open exact scan (sign-in required)" }).first().click();
  await expect(page).toHaveURL(/\/account\?next=/);
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toBe("/extensions/example.one/versions/1.0.0/scans/scan-1");
});
