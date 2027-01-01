import { expect, test } from "@playwright/test";

const surfaces = [
  ["/", /Check extensions before you install/i],
  ["/registry", /Find an extension\s+security report/i],
  ["/analyze", /What do you want to check/i],
  ["/cli", /Audit every VS Code-based editor on your machine/i],
  ["/workspace", /Review updates with your team/i],
  ["/monitor", /Approve once\.\s*Return only when it changes/i],
  ["/account", /Sign in to GuardRails/i],
  ["/benchmark", /Extension scanner benchmark/i],
] as const;

for (const [path, heading] of surfaces) {
  test(`${path} remains usable on a phone viewport`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(page.locator("h1")).toHaveText(heading);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

test("Registry search is the primary public route", async ({ page }) => {
  let fixtureHits = 0;
  await page.route(
    (url) => url.pathname === "/api/marketplace/search" && url.searchParams.get("q") === "vyper guard",
    async (route) => {
      fixtureHits += 1;
      await route.fulfill({
        json: {
          query: "vyper guard",
          exact_match: { extension_id: "acme.vyper-guard", version: "1.0.0", display_name: "Vyper Guard", publisher: "Acme", publisher_verified: true, registry: "vs-marketplace", match_reason: "exact_identity" },
          matching_extensions: [],
          related_extensions: [],
        },
      });
    },
  );
  await page.goto("/");
  await page.getByRole("textbox", { name: "Find an extension" }).first().fill("vyper guard");
  await page.getByRole("button", { name: "Find extension" }).first().click({ noWaitAfter: true });
  const profile = page.getByRole("link", { name: "Open Vyper Guard extension profile" });
  await expect(profile).toHaveAttribute("href", "/extensions/acme.vyper-guard");
  expect(fixtureHits).toBe(1);
});

test("Workspace explains the team decision outcome before sign-in", async ({ page }) => {
  await page.goto("/workspace");
  await expect(page.locator("h1")).toHaveText(/Review updates with your team/);
  await expect(page.getByText("Cline", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Create your workspace/i })).toHaveAttribute("href", "/account?next=/workspace");
  await expect(page.getByRole("link", { name: "Browse public reports" })).toHaveAttribute("href", "/registry");
});

test("legacy discovery routes preserve the customer journey", async ({ page }) => {
  await page.goto("/public-scan");
  await expect(page).toHaveURL(/\/registry$/);
  await page.goto("/catalog?q=vyper%20guard");
  await expect(page).toHaveURL(/\/registry\?q=vyper(?:%20|\+)guard/);
  await page.goto("/scan?mode=upload");
  await expect(page).toHaveURL(/\/analyze\?mode=upload/);
});

test("extension profile and report use one current outcome", async ({ page }) => {
  await page.goto("/extensions/GitHub.copilot");
  await expect(page.getByText("Current release", { exact: true })).toBeVisible();
  await expect(page.locator("#overview").getByRole("link", { name: "Read Analysis Report", exact: true })).toHaveAttribute("href", "/extensions/GitHub.copilot/versions/1.388.0");
  await expect(page.getByText("Primary severity", { exact: true })).toHaveCount(0);
  await page.goto("/extensions/GitHub.copilot/versions/1.388.0");
  const outcome = page.getByRole("region", { name: "Security outcome" });
  await expect(outcome.locator("strong")).toHaveText(/^(Allow|Incomplete)$/);
  await expect(outcome).toContainText("Coverage · 100%");
  await expect(page.getByText("Operational action", { exact: true })).toHaveCount(0);
});

test("public summary links to an exact published report and private IDs remain gated", async ({ page }) => {
  await page.goto("/extensions/GitHub.copilot/versions/1.388.0");
  await expect(page.getByText("Extension Security Summary", { exact: true })).toBeVisible();
  await expect(page.getByText("Raw evidence", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Open Full Analysis/i })).toBeVisible();
  const action = page.getByRole("link", { name: /Open Full Analysis/i });
  const next = await action.getAttribute("href");
  expect(next).toMatch(/^\/extensions\/GitHub\.copilot\/versions\/1\.388\.0\/scans\/[^/]+$/);
  await page.goto(next!);
  await expect(page.getByText("Saved scan report", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toBeVisible();
  const destination = next!.replace(/[^/]+$/, "unpublished-fixture-id") + "?tab=files&path=a%2Fb&path=a%2Bb";
  await page.goto(destination);
  await expect(page).toHaveURL(/\/account\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(destination);
  await expect(page.getByText("Saved scan report", { exact: true })).toHaveCount(0);
});

test("Registry cards lead to the public extension profile", async ({ page }) => {
  await page.goto("/registry");
  const profile = page.locator('a[aria-label^="Open "][aria-label$=" extension profile"]').first();
  await expect(profile).toHaveAttribute("href", /^\/extensions\/[^/]+$/);
});

test("registry and sitemap link to the same public release review", async ({ page, request }) => {
  await page.goto("/registry");
  const reviews = page.getByRole("navigation", { name: "Published release reviews" });
  // The local provider has no notice store. Unconfirmed assessments must not be advertised.
  if (await page.getByText("Notice status could not be verified", { exact: true }).isVisible()) {
    await expect(reviews).toHaveCount(0);
    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.ok()).toBe(true);
    const xml = await sitemap.text();
    expect(xml).toContain("<loc>https://abscissa.dev/registry</loc>");
    expect(xml).not.toMatch(/<loc>https:\/\/abscissa\.dev\/extensions\/[^/]+\/versions\//);
    return;
  }
  const link = reviews.getByRole("link").first();
  await expect(link).toHaveAttribute("href", /^\/extensions\/[^/]+\/versions\/[^/]+$/);
  const path = await link.getAttribute("href");
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  expect(await sitemap.text()).toContain(`<loc>https://abscissa.dev${path}</loc>`);
  await link.click();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await expect(page.getByText("Extension Security Summary", { exact: true })).toBeVisible();

  // Crawlers request the release directly, without the registry's streamed metadata.
  const release = await page.reload();
  expect(release?.ok()).toBe(true);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://abscissa.dev${path}`);
});

test("Registry search clears old results while a new request is pending", async ({ page }) => {
  let releaseSecondSearch: (() => void) | undefined;
  await page.route("**/api/marketplace/search?*", async (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    const item = (name: string, extension_id: string) => ({ extension_id, display_name: name, publisher: "publisher", publisher_display_name: "Publisher", publisher_verified: false, short_description: "Test extension", version: "1.0.0", last_updated: "", install_count: 0, rating_average: 0, rating_count: 0, icon_url: "", registry: "vs-marketplace", normalized_identity: extension_id, source: "registry", match_reason: "exact_name", icon_state: "fallback" });
    const respond = (name: string, extension_id: string) => route.fulfill({ json: { query, normalized_query: undefined, exact_match: item(name, extension_id), matching_extensions: [], related_extensions: [], results: [item(name, extension_id)], source: "registry" } });
    if (query === "second") {
      await new Promise<void>((resolve) => { releaseSecondSearch = () => { respond("Second result", "publisher.second"); resolve(); }; });
      return;
    }
    await respond("First result", "publisher.first");
  });
  await page.goto("/registry");
  const search = page.getByRole("textbox", { name: "Find an extension" });
  await search.fill("first");
  await page.getByRole("button", { name: "Find extension" }).click();
  await expect(page.getByRole("link", { name: /Open First result extension profile/i })).toBeVisible();

  await search.fill("second");
  await page.getByRole("button", { name: "Find extension" }).click();
  await expect(page.getByRole("status", { name: "Searching the Extension Registry…" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open First result extension profile/i })).toHaveCount(0);
  releaseSecondSearch?.();
  await expect(page.getByRole("link", { name: /Open Second result extension profile/i })).toBeVisible();
});

test("phone navigation keeps sign-in accessible without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/extensions/GitHub.copilot");
  const navigation = page.getByRole("button", { name: "Open navigation" });
  const signIn = page.getByRole("link", { name: /Sign in/ });
  await expect(navigation).toBeVisible();
  await navigation.click();
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute("href", "/account");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("release comparison discloses when no analyzed baseline exists", async ({ page }) => {
  await page.goto("/extensions/GitHub.copilot");
  await expect(page.getByText("Check two versions to see which permissions changed.")).toBeVisible();
  await expect(page.getByText("Each scan covers one version.")).toBeVisible();
});

test("signed-out published release APIs compare both exact versions and export original evidence", async ({ request }) => {
  const base = "/api/extensions/e2e.compare-fixture";
  // CI occasionally loses this first localhost transport connection before HTTP.
  // Retry one ECONNRESET only; Playwright never retries an HTTP error here.
  const from = await request.get(base + "/versions/1.0.0/scans/e2e-published-v1", { maxRetries: 1 });
  expect(from.ok()).toBe(true);
  expect((await from.json()).scan.id).toBe("e2e-published-v1");
  const comparison = await request.get(base + "/compare?from=1.0.0&to=2.0.0&fromScanId=e2e-published-v1&toScanId=e2e-published-v2");
  expect(comparison.ok()).toBe(true);
  expect(await comparison.json()).toMatchObject({ comparable: true });
  const download = await request.get(base + "/versions/1.0.0/scans/e2e-published-v1/export");
  expect(download.ok()).toBe(true);
  expect(download.headers()["content-disposition"]).toContain("e2e-published-v1");
  expect((await download.json()).identity.id).toBe("e2e-published-v1");
  const privateReport = await request.get(base + "/versions/1.0.0/scans/unpublished-fixture-id");
  expect(privateReport.status()).toBe(404);
});
