import { expect, test } from "@playwright/test";

test("signed-out content waits for the workspace session", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  await page.route("**/api/auth/session*", async route => {
    await pending;
    await route.fulfill({ json: { user: null } });
  });
  try {
    await page.goto("/workspace", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Opening workspace…")).toBeVisible();
    await expect(page.getByLabel("Example workspace preview")).toHaveCount(0);
    await expect(page.getByText("Create your workspace")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByLabel("Example workspace preview")).toBeVisible();
});

test("registry figures are readable above consent on a short laptop", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 625 });
  await page.goto("/");
  const banner = page.getByLabel("Analytics cookie consent");
  await expect(banner).toBeVisible();
  const figures = page.getByLabel("Registry statistics").locator("dl");
  await expect(figures.locator("dt")).toHaveCount(4);
  const stats = await figures.boundingBox();
  expect(stats!.y + stats!.height).toBeLessThanOrEqual((await banner.boundingBox())!.y);
});

test("the guide index exposes real links without JavaScript", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled:false, viewport:{width:390,height:844} });
  try {
    await page.goto("/guides");
    const guides = page.locator("main article h2 a");
    const hrefs = await guides.evaluateAll(nodes => nodes.map(n => n.getAttribute("href")));
    expect(hrefs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const href of hrefs) expect(href).toMatch(/^\/guides\/[a-z0-9-]+$/);
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href","https://abscissa.dev/guides");
    await expect(page.locator("h1")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await page.close();
  }
});

test("the sign-in menu and dark shell work on a content page", async ({ page }) => {
  await page.setViewportSize({width:1366,height:768});
  await page.goto("/guides");
  const menu = page.getByRole("button", { name:"More", exact:true });
  await menu.click();
  await expect(page.getByRole("menu", { name:"More" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name:"More" })).toBeHidden();
  await expect(page.getByRole("banner").getByRole("link", { name:"Sign in" })).toBeVisible();
});

test("registry layout fits small screens and desktop without scrolling sideways", async ({ page }) => {
  await page.goto("/registry");
  const metrics = page.getByLabel("Registry snapshot");
  await expect(metrics).toBeVisible();
  for (const width of [360, 768, 1366]) {
    await page.setViewportSize({width, height: 820});
    await expect(page.getByRole("button", {name:"Find extension"})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const first = await metrics.locator("strong").first().boundingBox();
    const last = await metrics.locator("strong").last().boundingBox();
    if (width === 1366) expect(last!.y).toBeCloseTo(first!.y, 0);
    if (width === 360) expect(last!.y).toBeGreaterThan(first!.y);
  }
});

test("registry and comparison inherit dark controls without white input fills", async ({ page }) => {
  for (const path of ["/registry", "/compare"]) {
    await page.goto(path);
    const fields = page.locator("[data-ui-controls] :is(input,select)");
    await expect(fields.first()).toBeVisible();
    const lightFields = await fields.evaluateAll(nodes => nodes.filter(el => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        const color = getComputedStyle(n).backgroundColor;
        if (color === "rgba(0, 0, 0, 0)") continue;
        const channels = color.match(/\d+/g)?.slice(0, 3).map(Number);
        return !channels || Math.max(...channels) > 100;
      }
      return true;
    }).map(node => node.outerHTML.slice(0, 130)));
    expect(lightFields).toEqual([]);
  }
});

test("report import remains above consent on a short laptop", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 618 });
  await page.goto("/reports");
  const banner = page.getByLabel("Analytics cookie consent");
  const action = page.getByRole("link", { name: "Import or analyze" });
  await expect(banner).toBeVisible();
  await expect(action).toBeVisible();
  const box = await action.boundingBox();
  expect(box!.y + box!.height).toBeLessThan((await banner.boundingBox())!.y);
});
