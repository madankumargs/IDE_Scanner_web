import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const id = "redhat.fabric8-analytics";
const release = "/extensions/redhat.fabric8-analytics/versions/1.1.0";
const exact = release + "/scans/02dbeb9d-d7a9-4dac-b9fa-52358078e54b";
const note = /withdrew the confirmed-malware classification/;

const snapshot = JSON.parse(readFileSync("public/registry-snapshot.json", "utf8"));
for (const view of ["inventory", "history"]) {
  test(`corrected assessment replaces the withdrawn claim in ${view}`, async ({ page }) => {
    const history = view === "history";
    const rows = history ? snapshot.history : snapshot.inventory.items;
    const index = rows.findIndex((row: { scan_id: string }) => exact.endsWith("/" + row.scan_id));
    expect(index).toBeGreaterThanOrEqual(0);
    const pageNumber = 1 + Math.floor(index / 24);
    await page.goto(`/registry?filter=${id}&page=${pageNumber}${history ? "&view=history" : ""}`);
    const card = page.locator("article").filter({ hasText: id });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Classification corrected");
    await expect(card).toContainText(note);
    expect(await card.locator("p").evaluate(p => p.scrollHeight <= p.clientHeight + 1)).toBe(true);
    await expect(card).not.toContainText(/Confirmed malicious intelligence|Critical severity/i);
    await expect(card.getByRole("link", { name: "View exact report" })).toHaveAttribute("href", exact);
    await page.reload();
    await expect(card).toContainText(note);
    await expect(card.getByRole("link", { name: "View exact report" })).toHaveAttribute("href", exact);
  });
}

for (const extension of ["Blackboxapp.blackbox", "GitHub.codespaces"]) {
  test(`shows the recorded review for ${extension} or explicitly reports missing notice status`, async ({ page }) => {
    const index = snapshot.inventory.items.findIndex((row: { extension_id: string }) => row.extension_id.toLowerCase() === extension.toLowerCase());
    expect(index).toBeGreaterThanOrEqual(0);
    await page.goto(`/registry?filter=${extension}&page=${1 + Math.floor(index / 24)}`);
    const card = page.locator("article").filter({ hasText: extension })
      .filter({ has: page.getByRole("link", { name: "View exact report" }) });
    await expect(card).toContainText(/Review required|Notice status unavailable/);
    await expect(card).not.toContainText("Analyzed · capabilities documented");
  });
}

test("the public version identifies the same correction before sign-in", async ({ page }) => {
  const response = await page.goto(release);
  expect(response?.status()).toBe(200);
  const outcome = page.getByRole("region", { name: "Security outcome" });
  await expect(outcome).toContainText("Classification corrected");
  await expect(outcome).toContainText(note);
  await expect(outcome).not.toContainText(/Confirmed malicious intelligence/i);
  await expect(page.getByRole("link", { name: /Open Full Analysis/i })).toHaveAttribute("href", exact);
});
