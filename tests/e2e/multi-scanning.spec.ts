import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import initial from "../../artifacts/multi-scanning/api-initial.json";
import completed from "../../artifacts/multi-scanning/api-final.json";
import quota from "../../artifacts/multi-scanning/api-quota.json";
import hashes from "../../artifacts/multi-scanning/api-hashes.json";
import analysis from "../../artifacts/multi-scanning/local-static-scans.json";

async function captureProof(page: import("@playwright/test").Page, name: string) {
  if (process.env.MULTI_SCAN_CAPTURE_PROOF !== "1") return;
  const folder = join(process.cwd(), "artifacts", "multi-scanning");
  mkdirSync(folder, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.getByTestId("multi-scanning-workspace").screenshot({
    path: join(folder, name),
    style: "nextjs-portal { visibility: hidden !important; }",
  });
}

const firstItem = {
  id: "item-one", extension_id: "publisher.one", version: "1.2.3", status: "completed",
  analysis_status: "complete", report_status: "ready", scan_id: "scan-one", attempt_count: 1,
  can_retry: false, decision: "allow", verdict: "benign",
  report_url: "/extensions/publisher.one/versions/1.2.3/scans/scan-one",
};
const secondItem = {
  id: "item-two", extension_id: "publisher.two", version: "2.0.0", status: "failed",
  analysis_status: "unknown", report_status: "unavailable", scan_id: null, attempt_count: 1,
  can_retry: true, error_message: "The scan failed. Try again.",
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("guardrails-consent", "denied"));
});

test("opens multi-extension scanning inside the dark workspace navigation", async ({ page }) => {
  await page.route("**/api/teams", route => route.fulfill({ json: { teams: [{ id: "team-one", name: "Demo team", role: "owner" }] } }));
  await page.route("**/api/teams/team-one/**", route => route.fulfill({ json: { items: [], members: [], alerts: [], badges: [], events: [], decisions: [] } }));
  await page.route("**/api/teams/team-one/inventory", route => route.fulfill({
    json: {
      devices: [], items: [], last_import_at: null,
      summary: {
        devices: 0, installations: 0, unique_extensions: 0, scanned: 0,
        review_required: 0, unscanned: 0, unknown: 0, monitored: 0,
      },
    },
  }));
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "account-one", provider: "github" }, profile: null } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { user_id: "account-one", used: 0, limit: 3, reset_at: "2026-12-19T00:00:00.000Z" } }));
  await page.route("**/api/multi-scans", route => route.fulfill({ json: { batches: [], next_cursor: null } }));
  await page.goto("/workspace");
  const entry = page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Multi-extension scanning" });
  await expect(entry).toBeVisible({ timeout: 15000 });
  await entry.click();
  await expect(page).toHaveURL(/\/workspace\/multi-scanning$/);
  const workspace = page.getByTestId("multi-scanning-workspace");
  await expect(workspace).toBeVisible();
  await expect(page.locator(".siteHeader")).toBeHidden();
  const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
  await expect(navigation.getByRole("link", { name: "Multi-extension scanning" })).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "Overview" })).toBeVisible();
  await expect(workspace).toHaveCSS("background-color", "rgb(9, 11, 16)");
  await expect(page.locator(".extensionSearch form")).toHaveCSS("background-color", "rgb(12, 15, 21)");
  await expect(page.getByLabel("Paste extension IDs")).toHaveCSS("background-color", "rgb(12, 15, 21)");
  await captureProof(page, "04-dark-workspace-shell.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(navigation.getByRole("link", { name: "Multi-extension scanning" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 1080 });
  await navigation.getByRole("link", { name: "Inventory" }).click();
  await expect(page).toHaveURL(/view=inventory/);
  await expect(page.getByRole("heading", { name: "No team inventory yet." })).toBeVisible({ timeout: 15000 });
  await expect(navigation.getByRole("button", { name: "Inventory" })).toHaveAttribute("aria-current", "page");
});

test("prompts guests to sign in before opening multi-scanning APIs", async ({ page }) => {
  let batchRequests = 0;
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: null, profile: null } }));
  await page.route("**/api/multi-scans**", route => {
    if (new URL(route.request().url()).pathname !== "/api/multi-scans/usage") batchRequests += 1;
    return route.fulfill({ status: 401, json: { error: "Sign in." } });
  });
  await page.goto("/workspace/multi-scanning");
  await expect(page.getByRole("heading", { name: "Scan several extensions together." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to continue" })).toHaveAttribute("href", "/account?next=%2Fworkspace%2Fmulti-scanning");
  await captureProof(page, "01-guest-sign-in-gate.png");
  expect(batchRequests).toBe(0);
});

test("replays the four local Open VSX reports from selection through automatic refresh", async ({ page }) => {
  const selection = initial.items.map(({ extension_id, version, registry }) => ({ extension_id, version, registry }));
  await page.addInitScript(items => {
    localStorage.setItem("guardrails:multi-scan:basket:local-review", JSON.stringify(items));
  }, selection);
  let submitted = false;
  let finished = false;
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "local-review", provider: "github" } } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { ...(submitted ? quota : { ...quota, used: 0 }), user_id: "local-review" } }));
  await page.route("**/api/multi-scans", route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON().items).toEqual(selection);
      submitted = true;
      return route.fulfill({ status: 202, json: initial });
    }
    return route.fulfill({ json: { batches: submitted ? [initial] : [] } });
  });
  await page.route("**/api/multi-scans/" + initial.id, route => route.fulfill({ json: finished ? completed : initial }));
  await page.goto("/workspace/multi-scanning");
  await expect(page.getByText("4/5", { exact: true })).toBeVisible();
  await captureProof(page, "05-four-selected.png");
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect(page.getByText(/· dispatched/)).toHaveCount(2);
  await expect(page.getByText(/· queued/)).toHaveCount(2);
  await captureProof(page, "06-two-active-two-queued.png");
  finished = true;
  await expect(page.getByRole("link", { name: "View report" })).toHaveCount(4, { timeout: 15000 });
  await expect(page.getByText("1 of 3 batches used today")).toBeVisible();
  await expect(page.locator('[class*="batchStatus"]')).toHaveClass(/statusCompleted/);
  await expect(page.locator('[class*="countComplete"]')).toHaveCSS("color", "rgb(142, 224, 176)");
  for (const item of completed.items) {
    const local = analysis.extensions.find(row => row.extension_id === item.extension_id);
    expect(local).toMatchObject({ version: item.version, decision: item.decision, checksum_matches: true });
    expect(hashes.find(row => row.scan_id === item.scan_id)?.artifact_sha256).toBe(local?.sha256);
    const row = page.getByRole("listitem").filter({ hasText: item.extension_id });
    await expect(row).toContainText("Version " + item.version + " · completed");
    await expect(row.getByRole("link", { name: "View report" })).toHaveAttribute("href", item.report_url);
  }
  await captureProof(page, "07-four-local-reports.png");
});

test("starts a batch, shows each result, and retries one failed item independently", async ({ page }) => {
  let submitted: unknown[] = [];
  let retryCount = 0;
  let detail = {
    id: "batch-one", status: "partial", total_items: 2, completed_items: 1, failed_items: 1, incomplete_items: 0,
    created_at: "2026-12-18T00:00:00.000Z", items: [firstItem, secondItem],
  };
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "account-one", provider: "github" }, profile: null } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { user_id: "account-one", used: 1, limit: 3, reset_at: "2026-12-19T00:00:00.000Z" } }));
  await page.route("**/api/multi-scans", async route => {
    if (route.request().method() === "POST") {
      submitted = route.request().postDataJSON().items;
      return route.fulfill({ status: 202, json: detail });
    }
    return route.fulfill({ json: { batches: [detail], next_cursor: null } });
  });
  await page.route("**/api/multi-scans/batch-one", route => route.fulfill({ json: detail }));
  await page.route("**/api/multi-scans/batch-one/items/item-two/retry", async route => {
    retryCount += 1;
    detail = { ...detail, status: "running", failed_items: 0, items: [firstItem, { ...secondItem, status: "reserved", attempt_count: 2, can_retry: false }] };
    return route.fulfill({ status: 202, json: detail });
  });

  await page.goto("/workspace/multi-scanning");
  await page.getByLabel("Paste extension IDs").fill("publisher.one, publisher.two");
  await page.getByRole("button", { name: "Add IDs" }).click();
  await expect(page.getByText("publisher.one", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect(page.getByText("Result: benign")).toBeVisible();
  await expect(page.locator('[class*="batchStatus"]')).toHaveClass(/statusPartial/);
  await expect(page.locator('[class*="countFailed"]')).toHaveCSS("color", "rgb(255, 146, 151)");
  await expect(page.getByRole("link", { name: "View report" })).toHaveAttribute("href", firstItem.report_url);
  await expect(page.getByText("The scan failed. Try again.")).toBeVisible();
  await captureProof(page, "02-independent-results-and-retry.png");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => retryCount).toBe(1);
  await expect(page.getByText("publisher.two").locator("..") ).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await captureProof(page, "03-single-item-retried.png");
  expect(submitted).toEqual([{ extension_id: "publisher.one" }, { extension_id: "publisher.two" }]);
});
