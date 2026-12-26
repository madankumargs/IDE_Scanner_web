import { expect, test } from "@playwright/test";

test("benchmark exposes complete frozen identities and keyboard-scrollable table semantics", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/benchmark");

  const region = page.getByRole("region", { name: "Scrollable benchmark evidence table" });
  const table = region.getByRole("table", { name: "Frozen artifact evidence" });
  await expect(table.getByRole("columnheader")).toHaveText([
    "Exact artifact", "Cohort", "Publication", "Evidence", "Indexes",
  ]);
  const rows = table.getByRole("row");
  await expect(rows).toHaveCount(31);
  const artifacts = table.getByRole("rowheader");
  await expect(artifacts).toHaveCount(30);
  for (const row of await rows.all().then((all) => all.slice(1))) {
    await expect(row.getByRole("cell")).toHaveCount(4);
    await expect(row.getByRole("rowheader").locator("code")).toHaveText(/@.+ · SHA-256 [0-9a-f]{64}$/i);
  }

  await region.scrollIntoViewIfNeeded();
  expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await region.focus();
  await expect(region).toBeFocused();
  await region.press("ArrowRight");
  await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
