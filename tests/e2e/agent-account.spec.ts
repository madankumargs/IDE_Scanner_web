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

test("configured login shows Agent alongside Google without a late status request", async ({ page }) => {
  test.skip(process.env.NEXT_PUBLIC_AGENT_LOGIN !== "1", "Agent-enabled builds only");
  let checks = 0;
  await page.route("**/auth/agent/status", route => { checks++; return route.abort(); });
  await page.route("**/api/auth/session?account=1", route =>
    route.fulfill({ json: { user: null }, headers: { "X-Abscissa-Agent": "1" } }));
  await page.goto("/account");
  await page.getByRole("button", { name: "Continue with Google" }).waitFor();
  expect(await page.getByRole("link", { name: "Continue with Agent" }).isVisible()).toBe(true);
  expect(checks).toBe(0);
  await page.goto("/account?source=hackathon");
  await page.getByRole("button", { name: "Continue with Google" }).waitFor();
  await expect(page.getByRole("link", { name: "Continue with Agent" })).toHaveCount(0);
});
