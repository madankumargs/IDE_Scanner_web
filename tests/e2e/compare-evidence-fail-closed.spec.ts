import { expect, test } from "@playwright/test";

const product = {
  extension: { id: "example.verified", display_name: "Verified example", publisher: "Example" },
  versions: ["3.0.0", "2.0.0", "1.0.0"].map((version) => ({ version, latest_scan_id: `latest-${version}` })),
};

test("mobile compare preserves the target and requires selection when a named baseline is absent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/extensions/example.verified", (route) => route.fulfill({ json: product }));
  const requests: URLSearchParams[] = [];
  await page.route("**/api/extensions/example.verified/compare?*", (route) => {
    requests.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: {
      comparable: true,
      from: { scan_id: "manual-baseline" },
      to: { scan_id: "available-target" },
    } });
  });

  await page.goto("/compare?extension=example.verified&from=1.5.0&fromScanId=missing-baseline&to=3.0.0&toScanId=available-target");
  const baseline = page.getByLabel("Comparison baseline");
  const compare = page.getByRole("button", { name: "Compare releases", exact: true });
  await expect(baseline).toHaveValue("");
  await expect(page.getByLabel("Release to inspect")).toHaveValue("3.0.0");
  await expect(page.getByRole("alert").filter({ hasText: "The requested baseline (1.5.0) is unavailable" })).toBeVisible();
  await expect(compare).toBeDisabled();
  expect(requests).toHaveLength(0);

  await baseline.selectOption("1.0.0");
  await compare.click();
  await expect(page.locator(".comparisonResult")).toContainText("Comparing 1.0.0 with 3.0.0");
  await expect(page.getByRole("alert").filter({ hasText: "The requested baseline" })).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].get("from")).toBe("1.0.0");
  expect(requests[0].has("fromScanId")).toBe(false);
  expect(requests[0].get("toScanId")).toBe("available-target");
});

test("an unavailable pinned scan links to the version summary, not another exact report", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/extensions/example.verified", (route) => route.fulfill({ json: product }));
  await page.route("**/api/extensions/example.verified/compare?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("toScanId")).toBe("missing-target");
    return route.fulfill({ json: {
      comparable: false,
      missing: ["3.0.0"],
      reason: "Both exact versions must complete Deep Scan before a comparison can be generated.",
      from: { scan_id: "available-baseline", decision: "allow" },
      to: { scan_id: null },
    } });
  });

  await page.goto("/compare?extension=example.verified&from=2.0.0&to=3.0.0&toScanId=missing-target");
  await page.getByRole("button", { name: "Compare releases", exact: true }).click();

  const result = page.locator(".comparisonResult");
  await expect(result.getByText("Not comparable yet")).toBeVisible();
  const baseline = result.locator(".releaseCard").filter({ hasText: "Baseline" });
  await expect(baseline.getByRole("link", { name: "Open scan report" })).toHaveAttribute("href", "/extensions/example.verified/versions/2.0.0/scans/available-baseline");
  const target = result.locator(".releaseCard").filter({ hasText: "Decision release" });
  await expect(target.getByText("SCAN EVIDENCE UNAVAILABLE")).toBeVisible();
  await expect(target.getByRole("link", { name: "Open version summary" })).toHaveAttribute("href", "/extensions/example.verified/versions/3.0.0");
  await expect(target.getByRole("link", { name: "Open scan report" })).toHaveCount(0);
});
