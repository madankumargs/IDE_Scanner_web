import { expect, test } from "@playwright/test";

for (const viewport of [{ width: 1360, height: 768 }, { width: 390, height: 844 }]) {
  test(`registry cards expose readable package identity at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/registry");
    await page.evaluate(async () => { await document.fonts.ready; });
    const profile = page.locator('article header a[aria-label$=" extension profile"]').first();
    await expect(profile).toBeVisible();

    // The previous 3-track grid put the entire icon/name link in a 40px
    // track, because the header has just two children.
    const card = profile.locator("xpath=../..");
    const [cardBox, linkBox, iconBox] = await Promise.all([
      card.boundingBox(),
      profile.boundingBox(),
      profile.locator(".extensionIcon").boundingBox(),
    ]);
    expect(cardBox).not.toBeNull();
    expect(linkBox).not.toBeNull();
    expect(iconBox).not.toBeNull();
    expect(linkBox!.width).toBeGreaterThan(cardBox!.width * 0.65);
    expect(iconBox!.width).toBeGreaterThanOrEqual(39);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    if (viewport.width > 1000) {
      // The data, not a large marketing header, belongs above the fold.
      expect(cardBox!.y).toBeLessThan(viewport.height - 70);
    }
  });
}

test("an exact registry report link retains the card's displayed identity", async ({ page }) => {
  await page.goto("/registry");
  const card = page.locator("article").filter({ has: page.getByRole("link", { name: "View exact report", exact: true }) }).first();
  const profile = card.locator("header a");
  const report = card.getByRole("link", { name: "View exact report", exact: true });
  await expect(report).toBeVisible();
  const profilePath = await profile.getAttribute("href");
  const version = await card.locator("footer code").innerText();
  expect(profilePath).toMatch(/^\/extensions\/[^/]+$/);
  const reportPath = await report.getAttribute("href");
  expect(reportPath).toMatch(/\/scans\/[0-9a-f-]{36}$/i);
  expect(reportPath?.split("/scans/")[0]).toBe(`${profilePath}/versions/${encodeURIComponent(version)}`);
});
