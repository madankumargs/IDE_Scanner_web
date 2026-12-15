import { expect, test } from "@playwright/test";

test("first workspace setup can resume after the profile service fails", async ({ page }) => {
  const team = { id: "pilot-team", name: "Pilot reviewers", slug: "pilot-reviewers", role: "owner" };
  const teamWrites: unknown[] = [];
  let profileWrites = 0;
  let loadedWorkspace = false;
  let onboardingComplete = false;

  await page.addInitScript(() => {
    localStorage.setItem("guardrails-consent", "denied");
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const respond = (json: unknown, status = 200) => route.fulfill({ status, json });
    if (path === "/api/auth/session" && request.method() === "GET") {
      return respond({
        user: { id: "pilot-account", email: "pilot@example.test", provider: "cloudflare" },
        profile: { onboarding_completed: onboardingComplete },
      });
    }
    if (path === "/api/teams" && request.method() === "POST") {
      teamWrites.push(request.postDataJSON());
      return respond({ ...team, reused: teamWrites.length > 1 }, teamWrites.length === 1 ? 201 : 200);
    }
    if (path === "/api/profile" && request.method() === "PATCH") {
      profileWrites += 1;
      if (profileWrites === 1) return respond({ error: "Profile service temporarily unavailable." }, 503);
      onboardingComplete = true;
      return respond({ profile: { onboarding_completed: true } });
    }
    if (path === "/api/teams" && request.method() === "GET") {
      loadedWorkspace = true;
      return respond({ teams: onboardingComplete ? [team] : [] });
    }
    if (path === `/api/teams/${team.id}/watchlist` && request.method() === "GET") {
      return respond({ items: [] });
    }
    // Never let an unmocked request reach account, email, or team services.
    return respond({}, 404);
  });

  await page.goto("/account?next=/workspace");
  const setup = page.getByRole("region", { name: "Workspace setup" });
  const name = setup.getByLabel("Workspace name (optional)");
  const create = setup.getByRole("button", { name: "Create workspace", exact: true });
  await name.fill(team.name);
  await create.click();

  await expect(setup.getByText("Profile service temporarily unavailable.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/workspace$/);
  await expect(name).toHaveValue(team.name);
  await expect(create).toBeEnabled();

  await create.click();
  await expect(setup).toHaveCount(0);
  await expect(page).toHaveURL(/\/workspace$/);
  await expect.poll(() => loadedWorkspace).toBe(true);
  expect(profileWrites).toBe(2);
  expect(teamWrites).toEqual([
    { name: team.name, onboarding: true },
    { name: team.name, onboarding: true },
  ]);
});
