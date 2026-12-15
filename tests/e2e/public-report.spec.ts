import { expect, test } from "@playwright/test";

const report = "/extensions/GitHub.copilot/versions/1.388.0";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`public security summary is stable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(report);
    const outcome = page.getByRole("region", { name: "Security outcome" });
    // The compact public inventory omits provider records. Only the full
    // fixture can substantiate an Allow, even though both have 100% coverage.
    await expect(outcome).toContainText("Coverage · 100%");
    await expect(outcome).toContainText(/Allow[\s\S]*Required analyzers · Completed|Incomplete[\s\S]*Required analyzers · Unconfirmed/);
    await expect(page.getByRole("link", { name: /Sign in for Full Analysis/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /Read README and releases/i })).toHaveAttribute("href", "/extensions/GitHub.copilot");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  });
}
