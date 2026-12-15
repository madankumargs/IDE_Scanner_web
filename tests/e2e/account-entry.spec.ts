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
test("scanner animates, pauses, and a report can be changed", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("guardrails-consent","denied"));
  await page.goto("/");
  const scanner = page.getByRole("slider",{name:"Rotate scanner"});
  await expect(page.locator(".particles-canvas")).toHaveCount(1);
  const before = await scanner.screenshot({caret:"initial"});
  await expect.poll(async () => before.equals(await scanner.screenshot({caret:"initial"}))).toBe(false);
  await page.getByRole("button", { name:"Pause animation" }).click();
  await expect(page.getByRole("button", { name:"Play animation" })).toBeVisible();
  const frame = await scanner.screenshot({caret:"initial"});
  expect(frame.equals(await scanner.screenshot({caret:"initial"}))).toBe(true);
  const report = page.locator("[data-release-home] [aria-live=polite] a").first();
  const original = await report.getAttribute("href");
  await page.getByRole("button",{name:"Next report"}).click();
  await expect(report).not.toHaveAttribute("href",original!);
});

test("reduced motion stops autoplay but preserves manual scanner controls", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("guardrails-consent", "denied"));
  await page.goto("/");
  await expect(page.getByRole("button", {name: "Play animation"})).toBeVisible();
  const scanner = page.getByRole("slider", {name: "Rotate scanner"});
  const pixels = () => scanner.evaluate(el => (el as HTMLCanvasElement).toDataURL());
  const initial = await pixels();
  await scanner.press("ArrowRight");
  await expect(scanner).toHaveAttribute("aria-valuenow","15");
  expect((await pixels()) !== initial).toBeTruthy();
  await scanner.press("Escape");
  expect((await pixels()) === initial).toBeTruthy();
  const box = (await scanner.boundingBox())!;
  await page.mouse.move(box.x + box.width * .25, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .5, box.y + box.height / 2, {steps: 6});
  await page.mouse.up();
  expect(Number(await scanner.getAttribute("aria-valuenow"))).toBeCloseTo(90,-1);
  await scanner.dblclick();
  await expect(scanner).toHaveAttribute("aria-valuenow", "0");
  await expect(page.locator(".particles-canvas")).toHaveCount(1);
});

test("a phone swipe turns the scanner and preserves vertical page scrolling", async ({ browser, baseURL }) => {
  const page = await browser.newPage({baseURL, viewport:{width:390,height:844}, hasTouch:true, isMobile:true, reducedMotion:"reduce"});
  try {
    await page.addInitScript(() => localStorage.setItem("guardrails-consent","denied"));
    await page.goto("/");
    await expect(page.getByRole("button", {name:"Play animation"})).toBeVisible();
    const scanner = page.getByRole("slider", {name:"Rotate scanner"});
    const { x, y, width, height } = (await scanner.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (dx: number, dy: number) => {
      for (let step=0; step<=8; step++) {
        await cdp.send("Input.dispatchTouchEvent", {type:step===0?"touchStart":"touchMove",
          touchPoints:[{x:x+width/2+dx*step/8,y:y+height/2+dy*step/8}]});
      }
      await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
    };
    await swipe(95,0);
    expect(Number(await scanner.getAttribute("aria-valuenow"))).toBeGreaterThan(60);
    await swipe(0,-145);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(40);
  } finally {
    await page.close();
  }
});
