import { test, expect } from "@playwright/test";

test("public extension checker remains disabled", async ({ page, request }) => {
  await page.goto("/registry");
  await expect(page.getByRole("link", { name: "Check an extension list" })).toHaveCount(0);
  const response = await request.post("/api/public/extension-list", { data: { text: "example.test@1.0" } });
  expect(response.status()).toBe(404);
  const checker = await page.goto("/extensions/check");
  expect(checker?.status()).toBe(404);
  await expect(page.getByLabel("Extension versions")).toHaveCount(0);
});

// Preserve the activation acceptance tests until hosted quota approval exists.
test.describe.fixme("checker UI after separately approved activation", () => {
test("public checker sorts results, labels history and keeps input out of URLs", async ({ page }, testInfo) => {
  const sent: string[] = [];
  const input = "good.example@1.0\nblocked.example@2.0\nmissing.example@3.0\nbroken";
  await page.route("**/api/public/extension-list", async route => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.postDataJSON()).toEqual({ text: input });
    await route.fulfill({ json: { results: [
      { line: 1, extension: "good.example", version: "1.0", status: "pass", reason: "Current analysis allows this release." },
      { line: 2, extension: "blocked.example", version: "2.0", status: "fail", reason: "Human review is required." },
      { line: 3, extension: "missing.example", version: "3.0", status: "unreviewed", reason: "No exact analysis.",
        lastAnalyzed: { version: "2.0", scannedAt: "2026-01-01T00:00:00Z", report: null, assessmentCurrent: false } },
      { line: 4, status: "invalid", reason: "Use publisher.name@version with a concrete version." },
    ] } });
  });
  page.on("request", request => {
    if (!request.url().endsWith("/api/public/extension-list")) sent.push(request.url() + (request.postData() || ""));
  });
  await page.goto("/extensions/check");
  await expect(page.getByText(/does not distinguish VS Code Marketplace from Open VSX/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Team capability policy/ })).toHaveAttribute("href", "/workspace?view=capabilities");
  await page.getByLabel("Extension versions").fill(input);
  await page.getByRole("button", { name: "Check versions" }).click();
  const rows = page.locator("section ol li");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Line 2");
  await expect(rows.nth(1)).toContainText("Line 4");
  await expect(rows.nth(2)).toContainText("Last analyzed version · 2.0");
  await expect(rows.nth(3)).toContainText("Line 1");
  await expect(page.getByLabel("Result counts")).toContainText("Needs attention");
  expect(page.url()).not.toContain("good.example");
  expect(sent.join(" ")).not.toContain("good.example");
  await testInfo.attach("public-extension-list-results", { body: await page.screenshot(), contentType: "image/png" });
});

test("public checker reports unavailable service and rejects oversized lists locally", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/public/extension-list", async route => {
    requests++;
    await route.fulfill({ status: 503, json: { error: "Public lookup is temporarily unavailable." } });
  });
  await page.goto("/extensions/check");
  const input = page.getByLabel("Extension versions");
  const submit = page.getByRole("button", { name: "Check versions" });
  await input.fill(Array(31).fill("a.b@1.0").join("\n"));
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: /at most 30 lines|temporarily unavailable/i })).toContainText("at most 30 lines");
  expect(requests).toBe(0);
  await input.fill("a.b@1.0");
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: /at most 30 lines|temporarily unavailable/i })).toContainText("temporarily unavailable");
  expect(requests).toBe(1);
});
});
