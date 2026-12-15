import { expect, test, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function readableAction(action: Locator) {
  await expect(action).toBeVisible();
  const contrast = await action.evaluate((node) => {
    const style = getComputedStyle(node);
    const luminance = (color: string) => {
      const parts = color.match(/[\d.]+/g)!.map(Number);
      if (parts[3] === 0) throw Error("Missing action surface");
      const channels = parts.slice(0, 3).map((v) => {
        const value = v / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const text = luminance(style.color);
    const bg = luminance(style.backgroundColor);
    return (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

const profile = "/extensions/GitHub.copilot";
test("a profile links to versions and its publisher without JavaScript", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  try {
    await page.goto(profile);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://abscissa.dev" + profile,
    );
    const links = await page
      .locator("#versions a")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href")));
    expect(links).toContain(profile + "/versions/1.388.0");
    expect(new Set(links).size).toBe(links.length);
    await expect(page.locator("#documentation a").filter({ hasText: "Open the publisher" })).toHaveAttribute(
      "href",
      /^https:\/\//,
    );
  } finally {
    await page.close();
  }
});

for (const width of [360, 1366]) {
  test(`readable profile, public summary and saved scan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(profile);
    const fit = async () => {
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    };
    const review = page.getByRole("link", { name: "Read Analysis Report", exact: true });
    await readableAction(review);
    await fit();
    const violations = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    expect(violations.violations.flatMap((v) => v.nodes.map((n) => [n.target, n.failureSummary]))).toEqual(
      [],
    );
    await review.click();
    const signIn = page.getByRole("link", { name: /Sign in for Full Analysis/i });
    await readableAction(signIn);
    await fit();
    const path = new URL((await signIn.getAttribute("href"))!, page.url()).searchParams.get("next")!;
    expect(path.startsWith(profile + "/versions/1.388.0/scans/")).toBe(true);
    await page.goto(path);
    await expect(page).toHaveURL(url => url.pathname === "/account" && url.searchParams.get("next") === path);
    await expect(page.getByRole("heading", { name: "Sign in to GuardRails" })).toBeVisible();
    await expect(page.locator("#report-evidence")).toHaveCount(0);

    // Exercise the same report and all twelve sections with the local fixture provider.
    await page.route(url => url.origin === "http://127.0.0.1:8765" && url.pathname === path, route =>
      route.continue({ headers: { ...route.request().headers(), authorization: "Bearer fixture-report-reader" } })
    );
    await page.goto(path);
    await expect(page).toHaveURL(url => url.pathname === path);
    const next = page.getByRole("region", { name: "Security outcome" }).getByRole("link");
    await readableAction(next);
    await fit();
    const target = await next.getAttribute("href");
    expect(["#alerts", "#capabilities", "#coverage", "#report-workflow"]).toContain(target);
    await next.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(target);
    if (target !== "#report-workflow") {
      await expect(page.locator(".dossierRail [aria-current=location]")).toHaveAttribute("href", target!);
    } else {
      await expect(page.locator("#report-workflow")).toBeInViewport();
    }
    const tabs = page.locator(".dossierRail a");
    const names = await tabs.evaluateAll((links) => links.map(link => (link as HTMLAnchorElement).hash.slice(1)));
    expect(names).toHaveLength(12);
    const issues: unknown[] = [];
    for (const section of names) {
      if (width < 820) {
        await page.locator(".dossierRail select").selectOption(section);
      } else {
        await page.locator(`.dossierRail a[href="#${section}"]`).click();
      }
      await expect(page.locator(".dossierRail [aria-current=location]")).toHaveAttribute("href", "#" + section);
      await fit();
      const audit = await new AxeBuilder({ page })
        .include(section === "overview" ? "main" : "#report-evidence")
        .withRules(["color-contrast"])
        .analyze();
      for (const rule of audit.violations) {
        for (const node of rule.nodes) issues.push([section, node.target, node.failureSummary]);
      }
    }
    expect(issues).toEqual([]);
  });
}

test("watch releases keeps the extension as the signed-out return target", async ({ page }) => {
  await page.goto(profile);
  await page.getByRole("button", { name: "Watch releases" }).click();
  await expect(page).toHaveURL(/\/account\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(profile);
});
