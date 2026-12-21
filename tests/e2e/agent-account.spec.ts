import { test, expect } from "@playwright/test";

test("public navigation never sends visitors to an agent demo", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "GuardRails home" })).toBeVisible();
  await expect(page.locator('a[href*="agent-pilot.abscissa.dev"],a[href="/auth/agent/start"]')).toHaveCount(0);
});

test("unconfigured login keeps personal providers and hides agent entry", async ({ page }) => {
  await page.route("**/auth/agent/status", route => route.fulfill({ status: 404 }));
  await page.goto("/account");
  for (const provider of ["GitHub", "Google", "email"]) {
    await expect(page.getByRole("button", { name: "Continue with " + provider })).toBeVisible();
  }
  await expect(page.getByRole("link", { name: "Continue with Agent" })).toHaveCount(0);
});
