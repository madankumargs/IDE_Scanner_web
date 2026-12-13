import { expect, test } from "@playwright/test";

for (const width of [390, 1366]) {
  test(`admin sign-in skips all customer setup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const handoff = "/api/admin/sso/start?challenge=" + "a".repeat(64);
    const writes: string[] = [];
    await page.route("**/api/**", (route) => {
      const req = route.request();
      if (req.method() !== "GET") writes.push(req.method());
      if (req.url().includes("/api/auth/session")) return route.fulfill({ json: {
        user: { email: "owner@example.test", provider: "github" }, canAdmin: true,
        profile: { onboarding_completed: false },
      }});
      if (req.url().endsWith(handoff)) return route.fulfill({ contentType: "text/plain", body: "Admin handoff" });
      return route.fulfill({ status: 404 });
    });
    await page.goto("/account?next=" + encodeURIComponent(handoff));
    await expect(page.getByText("Admin handoff")).toBeVisible();
    expect(writes).toEqual([]);
    await page.goto("/account?admin=denied");
    await expect(page.getByRole("button", { name: "Switch account" })).toBeVisible();
    await expect(page.getByText("Create workspace")).toHaveCount(0);
    await expect(page.getByText("Feedback")).toHaveCount(0);
    await expect(page.getByText("Optional analytics")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}
test("signed-out admin uses the right provider return path without workspace promotion", async ({ page }) => {
  await page.route("**/api/auth/session*", route => route.fulfill({json:{user:null}}));
  await page.route("**/api/auth/github?*", route => route.fulfill({contentType:"text/plain", body:"Provider redirect"}));
  await page.goto("/account?next=%2Fadmin");
  await expect(page.locator("h1")).toHaveText("Admin sign-in");
  await expect(page.getByText(/workspace|monitor an extension/i)).toHaveCount(0);
  await page.getByRole("button", {name:"Continue with GitHub"}).click();
  await expect(page).toHaveURL(/github\?next=%2Fadmin$/);
});
test("ribbon animates, pauses, and a report can be changed", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("guardrails-consent","denied"));
  await page.goto("/");
  const ribbon = page.locator("[data-release-home] canvas");
  const before = await ribbon.screenshot();
  await expect.poll(async () => before.equals(await ribbon.screenshot())).toBe(false);
  await page.getByRole("button", { name:"Pause animation" }).click();
  await expect(page.getByRole("button", { name:"Play animation" })).toBeVisible();
  const frame = await ribbon.screenshot();
  expect(frame.equals(await ribbon.screenshot())).toBe(true);
  const report = page.locator("[data-release-home] [aria-live=polite] a").first();
  const original = await report.getAttribute("href");
  await page.getByRole("button",{name:"Next report"}).click();
  await expect(report).not.toHaveAttribute("href",original!);
});
