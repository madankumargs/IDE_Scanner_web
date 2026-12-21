import { test, expect } from "@playwright/test";

for (const width of [320, 1280]) {
  test(`private pilot announcement at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const notice = page.getByRole("complementary", { name: "Agent sign-in pilot" });
    const link = notice.getByRole("link", { name: /Try Continue with Agent/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "https://agent-pilot.abscissa.dev/");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noreferrer/);
    expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const top = await page.locator(".siteHeader").boundingBox();
    expect(top?.y).toBeGreaterThan(0);
    const dismiss = notice.getByRole("button", { name: "Dismiss agent pilot announcement" });
    await dismiss.focus();
    await dismiss.press("Enter");
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole("link", { name: "GuardRails home" })).toBeVisible();
  });
}

test("the pilot notice stays off personal login", async ({ page }) => {
  await page.goto("/account");
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Agent sign-in pilot" })).toHaveCount(0);
});
