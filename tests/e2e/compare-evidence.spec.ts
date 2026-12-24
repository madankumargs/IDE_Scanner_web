import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const targetScan = "ae42c39a-e2f1-4610-be88-fc70ca018f33";
const previousScan = "1f487965-936e-458a-ba26-0b5e74366646";
const requestedTarget = "07bb23d3-4dc7-4138-8d8c-40aa45038477";

async function mockVersions(page: Page, versions: Array<Record<string, unknown>>) {
  await page.route(url => url.pathname === "/api/extensions/acme.editor", route => route.fulfill({ json: {
    extension: { id: "acme.editor", display_name: "Fixture editor", publisher: "Acme", registry: "vs-marketplace" },
    versions,
  } }));
}

test("empty comparison explains its evidence requirements without constructing an example result", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/compare");
  await expect(page.getByRole("heading", { name: "No comparison loaded" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Comparison requirements" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Find an extension ID" })).toHaveAttribute("href", "/registry");
  await expect(page.getByText("Comparison result", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("missing baseline stays unselected, with explicit unknown and unavailable evidence states", async ({ page }) => {
  await mockVersions(page, [
    { version: "2.0.0", is_latest: true, scan_state: "complete", latest_scan_id: targetScan },
    { version: "1.9.0", scan_state: "not_scanned" },
    { version: "1.8.0" },
  ]);
  let comparisons = 0;
  await page.route(url => url.pathname === "/api/extensions/acme.editor/compare", route => {
    comparisons++;
    return route.fulfill({ json: { comparable: false, reason: "Both exact versions must complete Deep Scan." } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/compare?extension=acme.editor");
  const baseline = page.getByRole("combobox", { name: "Comparison baseline" });
  await expect(baseline).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Release to inspect" })).toHaveValue("2.0.0");
  await expect(page.getByRole("heading", { name: "No analyzed baseline listed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare releases" })).toBeDisabled();
  await expect(baseline.locator("option").filter({ hasText: "1.9.0 · No scan listed" })).toHaveCount(1);
  await expect(baseline.locator("option").filter({ hasText: "1.8.0 · Scan status not reported" })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Open listed report for decision release 2.0.0" })).toHaveAttribute("href", `/extensions/acme.editor/versions/2.0.0/scans/${targetScan}`);
  expect(comparisons).toBe(0);

  // An intentional choice can still verify older or unlisted evidence on the server.
  await baseline.selectOption("1.9.0");
  await expect(page.getByRole("heading", { name: "Comparison evidence is not complete" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open version summary for baseline 1.9.0" })).toHaveAttribute("href", "/extensions/acme.editor/versions/1.9.0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(accessibility.violations.filter(violation => violation.impact === "serious" || violation.impact === "critical")).toEqual([]);
  await page.getByRole("button", { name: "Compare releases" }).click();
  await expect(page.getByText("Not comparable yet", { exact: true })).toBeVisible();
  expect(comparisons).toBe(1);
  await expect(page.locator(".deltaStrip")).toHaveCount(0);
});

test("auto-baseline skips an unscanned intervening release", async ({ page }) => {
  await mockVersions(page, [
    { version: "2.0.0", is_latest: true, scan_state: "complete", latest_scan_id: targetScan },
    { version: "1.9.0", scan_state: "not_scanned" },
    { version: "1.8.0", scan_state: "complete", latest_scan_id: previousScan },
  ]);
  await page.goto("/compare?extension=acme.editor");
  await expect(page.getByRole("combobox", { name: "Comparison baseline" })).toHaveValue("1.8.0");
  await expect(page.getByRole("heading", { name: "Two completed scans listed" })).toBeVisible();
  await expect(page.getByText("Comparison result", { exact: true })).toHaveCount(0);
});

test("pinned scans retain exact identities through explicit comparison verification", async ({ page }) => {
  await mockVersions(page, [
    { version: "2.0.0", is_latest: true, scan_state: "complete", latest_scan_id: targetScan },
    { version: "1.8.0", scan_state: "not_scanned" },
  ]);
  const requests: URLSearchParams[] = [];
  await page.route(url => url.pathname === "/api/extensions/acme.editor/compare", route => {
    requests.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { comparable: false, reason: "The requested baseline scan is not available." } });
  });
  await page.goto(`/compare?extension=acme.editor&from=1.8.0&to=2.0.0&fromScanId=${previousScan}&toScanId=${requestedTarget}`);
  await expect(page.getByRole("combobox", { name: "Comparison baseline" })).toHaveValue("1.8.0");
  await expect(page.getByRole("heading", { name: "Verify the requested scans" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open requested report for baseline 1.8.0" })).toHaveAttribute("href", `/extensions/acme.editor/versions/1.8.0/scans/${previousScan}`);
  await expect(page.getByRole("link", { name: "Open requested report for decision release 2.0.0" })).toHaveAttribute("href", `/extensions/acme.editor/versions/2.0.0/scans/${requestedTarget}`);
  await page.getByRole("button", { name: "Compare releases" }).click();
  await expect(page.getByText("Not comparable yet", { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  const submitted = requests[0];
  expect(submitted?.get("from")).toBe("1.8.0");
  expect(submitted?.get("to")).toBe("2.0.0");
  expect(submitted?.get("fromScanId")).toBe(previousScan);
  expect(submitted?.get("toScanId")).toBe(requestedTarget);
  await expect(page.locator(".deltaStrip")).toHaveCount(0);
});

test("a missing explicitly requested release is not replaced with the latest listing", async ({ page }) => {
  await mockVersions(page, [
    { version: "2.0.0", is_latest: true, scan_state: "complete", latest_scan_id: targetScan },
    { version: "1.8.0", scan_state: "complete", latest_scan_id: previousScan },
  ]);
  await page.goto(`/compare?extension=acme.editor&to=1.7.0&toScanId=${requestedTarget}`);
  await expect(page.getByRole("combobox", { name: "Release to inspect" })).toHaveValue("");
  await expect(page.locator('p[role="alert"]').filter({ hasText: "The requested release (1.7.0) is unavailable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare releases" })).toBeDisabled();
  await expect(page.getByRole("link", { name: /Open requested report/ })).toHaveCount(0);
});
