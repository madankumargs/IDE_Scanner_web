import { expect, test } from "@playwright/test";

const publicRoutes = [
  ["/", /Check extensions before you install/i],
  ["/registry", /Find an extension\s+security report/i],
  ["/benchmark", /Extension scanner benchmark/i],
] as const;

for (const [path, heading] of publicRoutes) {
  test(`launch public route ${path} is usable on desktop and mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    await expect(page.locator("h1")).toHaveText(heading);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("h1")).toHaveText(heading);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

test("launch conversion gates preserve public reports and expose the next action", async ({ page }) => {
  await page.route("**/api/deep-scans/health", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ accepting_requests: true, status: "ready" }) }));
  await page.goto("/extensions/GitHub.copilot/versions/1.388.0");
  await expect(page.getByRole("link", { name: /Sign in for Full Analysis/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Back to extension profile/i })).toHaveAttribute("href", "/extensions/GitHub.copilot");

  await page.goto("/workspace");
  await expect(page.getByRole("link", { name: /Create your workspace/i })).toBeVisible();
  await page.goto("/monitor?extension=GitHub.copilot");
  await expect(page.getByRole("link", { name: /Create free workspace/i })).toBeVisible();
});

test("homepage search metadata and public evidence are available without JavaScript", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const response = await page.goto("/");
    expect(response?.ok()).toBe(true);
    expect(response?.headers()["x-robots-tag"] ?? "").not.toMatch(/noindex/i);
    await expect(page).toHaveTitle("VS Code Extension Security | GuardRails by Abscissa");
    await expect(page.locator("main h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /^https:\/\/abscissa\.dev\/?$/);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", /^https:\/\/abscissa\.dev\/?$/);
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "GuardRails by Abscissa");
    const description = await page.locator('meta[name="description"]').getAttribute("content");
    expect(description).toContain("VS Code extension release");
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", description!);
    await expect(page.locator('meta[name="twitter:description"]')).toHaveAttribute("content", description!);
    await expect(page.locator('meta[name="robots"][content*="noindex" i]')).toHaveCount(0);
    const graphicUrl = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(graphicUrl).toBeTruthy();
    const graphicPath = new URL(graphicUrl!).pathname;
    expect(graphicPath).toBe("/opengraph-image");
    const graphic = await page.request.get(graphicPath);
    expect(graphic.ok()).toBe(true);
    expect(graphic.headers()["content-type"]).toContain("image/png");

    const schema = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((entry) => JSON.parse(entry));
    expect(schema.filter((entry) => entry["@type"] === "WebSite")).toEqual([
      expect.objectContaining({ name: "GuardRails by Abscissa", alternateName: "GuardRails", url: "https://abscissa.dev/" }),
    ]);
    await expect(page.getByRole("link", { name: "How the extension scanner works" })).toHaveAttribute("href", "/vscode-extension-security");
    const report = page.getByRole("complementary", { name: "Public extension report" });
    await expect(report.getByRole("link", { name: "Read the release report" })).toHaveAttribute("href", /^\/extensions\/[^/]+\/versions\/[^/]+\/scans\/[^/]+$/);
    await expect(report.getByText("Package SHA-256")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Registry statistics" })).toBeVisible();
    const search = page.getByRole("textbox", { name: "Find an extension" });
    await search.fill("GitHub.copilot");
    await page.getByRole("button", { name: "Find extension" }).click();
    await expect(page).toHaveURL(/\/registry\?q=GitHub\.copilot/);
    const robots = await page.request.get("/robots.txt");
    expect(robots.ok()).toBe(true);
    expect(await robots.text()).toMatch(/User-Agent: \*\nAllow: \//i);
    expect(await robots.text()).toContain("Sitemap: https://abscissa.dev/sitemap.xml");
    const sitemap = await page.request.get("/sitemap.xml");
    expect(sitemap.ok()).toBe(true);
    expect(await sitemap.text()).toContain("<loc>https://abscissa.dev/</loc>");
    expect(await sitemap.text()).toContain("<loc>https://abscissa.dev/vscode-extension-security</loc>");
  } finally {
    await context.close();
  }
});

for (const [width, height] of [[360, 800], [390, 844], [1440, 900]]) {
  test(`homepage historical proof and exact public report are distinct at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "Find an extension" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Find extension" })).toBeInViewport({ ratio: 1 });
    const art = page.locator("figure").filter({ has: page.getByText("Historical case study", { exact: false }) });
    await expect(page.getByRole("button", { name: /animation/ })).toBeVisible();
    await expect(art.getByText("18.94.0", { exact: true })).toBeVisible();
    await expect(art.getByText("Separate control", { exact: true })).toBeVisible();
    await expect(art.getByText("18.95.0", { exact: true })).toBeVisible();
    await expect(art.getByText(/Blocked · independently verified advisory match/)).toBeVisible();
    await expect(art.locator("time")).toHaveAttribute("datetime", "2026-09");
    const caseLink = art.getByRole("link", { name: "Read the Nx Console case study" });
    await expect(caseLink).toHaveAttribute("href", "/research/nx-console-18-95-0");
    await expect(page.getByRole("link", { name: "Compare two releases" })).toHaveAttribute("href", "/compare");

    const reportPanel = page.getByRole("complementary", { name: "Public extension report" });
    const report = reportPanel.getByRole("link", { name: "Read the release report" });
    await expect(report).toHaveAttribute("href", /^\/extensions\/[^/]+\/versions\/[^/]+\/scans\/[^/]+$/);
    await expect(reportPanel.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
    await expect(reportPanel.getByRole("link", { name: /compare/i })).toHaveCount(0);
    const reportHref = await report.getAttribute("href");
    await report.click();
    await expect(page).toHaveURL(url =>
      url.pathname === "/account" && url.searchParams.get("next") === reportHref
    );
    await expect(page.getByRole("heading", { name: "Sign in to GuardRails" })).toBeVisible();
    await expect(page.locator("#report-evidence")).toHaveCount(0);
    await page.goto("/");
    await caseLink.click();
    await expect(page).toHaveURL(/\/research\/nx-console-18-95-0$/);
    await expect(page.locator("h1")).toContainText("Nx Console 18.95.0");
  });
}
