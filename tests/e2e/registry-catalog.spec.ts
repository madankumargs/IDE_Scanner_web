import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const snapshot = JSON.parse(readFileSync("public/registry-snapshot.json", "utf8"));
const row = snapshot.inventory.items[244] as { extension_id: string };

test("finds a report beyond the first source window and restores a shared history URL", async ({ page }) => {
  expect(row.extension_id).toBeTruthy();
  await page.goto(`/registry?view=history&filter=${encodeURIComponent(row.extension_id)}&sort=name`);
  const filter = page.getByRole("textbox", { name: "Filter public extension reports" });
  await expect(filter).toHaveValue(row.extension_id);
  await expect(page.locator("article").filter({ hasText: row.extension_id }).first()).toBeVisible();
  await page.reload();
  await expect(filter).toHaveValue(row.extension_id);
  await expect(page.getByRole("combobox", { name: "Sort", exact: true })).toHaveValue("name");
});

test("pages without duplicate reports and restores controls after back", async ({ page }) => {
  await page.goto("/registry?view=history&sort=name");
  const cards = page.locator("article");
  await expect(cards).toHaveCount(24);
  const first = await cards.getByRole("link", { name: /View exact report|View extension/ }).evaluateAll(links => links.map(a => a.getAttribute("href")));
  const nav = page.getByRole("navigation", { name: "Published report pages" });
  await nav.getByRole("link", { name: "Next" }).click();
  await expect(nav).toContainText("Page 2");
  const second = await cards.getByRole("link", { name: /View exact report|View extension/ }).evaluateAll(links => links.map(a => a.getAttribute("href")));
  expect(second.filter(href => first.includes(href))).toEqual([]);
  await page.getByRole("combobox", { name: "Severity", exact: true }).selectOption("high");
  await expect(page).toHaveURL(/severity=high/);
  await expect(page).not.toHaveURL(/page=2/);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Severity", exact: true })).toHaveValue("high");
  await page.goBack();
  await expect(page).toHaveURL(/page=2/);
  await expect(nav).toContainText("Page 2");
  await expect(page.getByRole("combobox", { name: "Severity", exact: true })).toHaveValue("all");
});

test("debounced text search resets the page and shows the full matching count", async ({ page }) => {
  await page.goto("/registry?page=2");
  const filter = page.getByRole("textbox", { name: "Filter public extension reports" });
  await filter.fill(row.extension_id);
  await expect(page).toHaveURL(/filter=/);
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.locator("article").filter({ hasText: row.extension_id }).first()).toBeVisible();
  await expect(page.getByText(/\d+ of \d+ reports/)).toBeVisible();
});
