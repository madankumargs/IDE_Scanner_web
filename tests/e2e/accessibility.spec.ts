import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const routes = ["/integrations", "/", "/guides", "/cli", "/ide", "/badge", "/settings", "/detections", "/solutions/developers", "/reports", "/security", "/status", "/privacy", "/analyze", "/registry", "/compare", "/workspace", "/research", "/pricing", "/benchmark", "/extensions/GitHub.copilot/versions/1.388.0"];

for (const route of routes) {
  test(`${route} has no serious WCAG 2.1 A/AA violations`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(route);
    const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const blocking = report.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
    expect(blocking, blocking.map((violation) => `${violation.id}: ${violation.help}`).join("\n")).toEqual([]);
  });
}

for (const path of ["/registry", "/"]) {
  test(`${path} populated search results stay readable on desktop and mobile`, async ({ page }) => {
    await page.route("**/api/marketplace/search?*", route => route.fulfill({ json: {
      query: "GitHub.copilot",
      exact_match: {
        extension_id: "GitHub.copilot", version: "1.388.0", display_name: "GitHub Copilot",
        registry: "vs-marketplace", publisher: "GitHub", publisher_verified: true,
        match_reason: "exact_identity", install_count: 75000000,
      },
      matching_extensions: [], related_extensions: [],
    } }));
    await page.goto(path);
    await page.getByRole("textbox", { name: "Find an extension" }).fill("GitHub.copilot");
    await page.getByRole("button", { name: "Find extension" }).click();
    const link = page.locator(".discoveryResults").getByRole("link", { name: "Open GitHub Copilot extension profile" });
    await expect(link).toBeVisible();
    for (const width of [1366, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await link.scrollIntoViewIfNeeded();
      const report = await new AxeBuilder({ page }).include(".discoveryResults").withRules(["color-contrast"]).analyze();
      expect(report.violations.flatMap(v => v.nodes.map(n => n.failureSummary))).toEqual([]);
      expect(await link.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
    }
  });
}
