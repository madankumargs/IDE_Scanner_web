import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { makePendingSelectionDestination } from "../../lib/multiScan/pendingSelection";

const selection = { extension_id: "Publisher.Tool", version: "1.2.3+build.4", registry: "openvsx" as const };
const basketKey = "guardrails:multi-scan:basket:account-one";
const destination = makePendingSelectionDestination(selection) + "&view=choose#choose";

test("same-account focus recheck preserves the key for an uncertain submission", async ({ page }) => {
  const keys: string[] = [];
  await page.addInitScript(() => localStorage.setItem("guardrails:multi-scan:basket:account-a", JSON.stringify([{ extension_id: "private.tool" }])));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { user_id: "account-a", used: 0, limit: 3, reset_at: "2026-12-25T00:00:00Z" } }));
  await page.route("**/api/multi-scans", route => {
    if (route.request().method() === "POST") {
      keys.push(route.request().headers()["idempotency-key"]);
      return route.fulfill({ status: 503, json: { error: "Uncertain submission" } });
    }
    return route.fulfill({ json: { batches: [] } });
  });
  await page.goto("/workspace/multi-scanning");
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Uncertain submission" })).toBeVisible();
  const checked = page.waitForResponse(response => new URL(response.url()).pathname === "/api/multi-scans/usage");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checked;
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  const draft = page.getByPlaceholder("publisher.extension, one or more");
  await draft.fill("other.tool");
  await draft.press("Enter");
  await expect(draft).toHaveValue("");
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect.poll(() => keys.length).toBe(3);
  expect(keys[2]).toBeTruthy();
  expect(keys[2]).not.toBe(keys[0]);
});

for (const operation of ["submit", "retry"] as const) {
  test(`account switch discards draft and ignores in-flight ${operation} completion`, async ({ page }) => {
    let owner = "account-a";
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const batch = { id: "batch-a", status: "failed", total_items: 1, completed_items: 0, failed_items: 1, incomplete_items: 0,
      created_at: "2026-12-18T00:00:00Z", items: [{ id: "item-a", extension_id: "private.tool", version: "1.0.0", status: "failed", analysis_status: "failed", report_status: "pending", attempt_count: 1, can_retry: true }] };
    await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { user_id: owner, used: 0, limit: 3, reset_at: "2026-12-25T00:00:00Z" } }));
    await page.route("**/api/multi-scans", async route => {
      if (route.request().method() === "POST") {
        expect(route.request().headers()["x-expected-user"]).toBe("account-a");
        await held; return route.fulfill({ status: 503, json: { error: "Old account error" } });
      }
      return route.fulfill({ json: { batches: owner === "account-a" ? [batch] : [] } });
    });
    await page.route("**/api/multi-scans/batch-a", route => route.fulfill({ json: batch }));
    await page.route("**/api/multi-scans/batch-a/items/item-a/retry", async route => {
      expect(route.request().headers()["x-expected-user"]).toBe("account-a");
      await held; return route.fulfill({ status: 503, json: { error: "Old account error" } });
    });
    await page.goto("/workspace/multi-scanning");
    const draft = page.getByLabel("Paste extension IDs");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await draft.fill("private.draft");
    if (operation === "submit") {
      await page.getByRole("button", { name: "Add IDs" }).click();
      await page.getByRole("button", { name: "Start batch" }).click();
    } else await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("button", { name: operation === "submit" ? "Submitting…" : "Retry" })).toBeDisabled();
    await draft.fill("private.draft");
    owner = "account-b";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(draft).toHaveValue("");
    await expect(page.getByText("private.tool", { exact: true })).toHaveCount(0);
    await draft.fill("new.draft");
    release();
    await expect(page.getByRole("alert").filter({ hasText: "Old account error" })).toHaveCount(0);
    await expect(draft).toHaveValue("new.draft");
    await page.getByRole("button", { name: "Add IDs" }).click();
    await expect(page.getByRole("button", { name: "Start batch" })).toBeEnabled();
  });
}

test("uses only the principal returned with eligibility and hides the basket after logout", async ({ page }) => {
  let signedOut = false;
  let posts = 0;
  await page.addInitScript(() => {
    localStorage.setItem("guardrails:multi-scan:basket:account-a", JSON.stringify([{ extension_id: "private.account-a" }]));
    localStorage.setItem("guardrails:multi-scan:basket:account-b", JSON.stringify([{ extension_id: "private.account-b" }]));
  });
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "account-a", provider: "github" } } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill(signedOut
    ? { status: 401, json: { error: "Sign in" } }
    : { json: { user_id: "account-b", used: 0, limit: 3, reset_at: "2026-12-25T00:00:00Z" } }));
  await page.route("**/api/multi-scans", route => {
    if (route.request().method() === "POST") posts++;
    expect(route.request().headers()["x-expected-user"]).toBe("account-b");
    return route.fulfill({ json: { batches: [] } });
  });
  await page.goto("/workspace/multi-scanning");
  await expect(page.getByText("private.account-b", { exact: true })).toBeVisible();
  await expect(page.getByText("private.account-a", { exact: true })).toHaveCount(0);
  signedOut = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("link", { name: "Sign in to continue" })).toBeVisible();
  await expect(page.getByText("private.account-b", { exact: true })).toHaveCount(0);
  expect(posts).toBe(0);
});

test("restores only after session verification, clears the handoff and waits for an explicit start", async ({ page }) => {
  let releaseSession!: () => void;
  const sessionReady = new Promise<void>(resolve => { releaseSession = resolve; });
  let submissions = 0;
  await page.addInitScript(key => {
    if (!sessionStorage.getItem("basket-seeded")) {
      localStorage.setItem(key, JSON.stringify([{ extension_id: "p.existing" }]));
      sessionStorage.setItem("basket-seeded", "1");
    }
  }, basketKey);
  await page.route("**/api/multi-scans/usage", async route => {
    await sessionReady;
    await route.fulfill({ json: { user_id: "account-one", used: 0, limit: 3, reset_at: "2026-12-25T00:00:00Z" } });
  });
  await page.route("**/api/multi-scans", route => {
    if (route.request().method() === "POST") submissions++;
    return route.fulfill({ json: { batches: [] } });
  });
  await page.goto(destination, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Checking your account…")).toBeVisible();
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), basketKey)).toEqual([{ extension_id: "p.existing" }]);
  releaseSession();
  await expect(page.getByRole("status").filter({ hasText: "your basket" })).toContainText("added to your basket");
  await expect(page).toHaveURL(url => !url.searchParams.has("addId") && url.searchParams.get("view") === "choose" && url.hash === "#choose");
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), basketKey)).toEqual([{ extension_id: "p.existing" }, selection]);
  await page.reload();
  await expect(page.getByText("Publisher.Tool", { exact: true })).toBeVisible();
  expect(submissions).toBe(0);
});

test("does not restore into a legacy session even when its provider label is github", async ({ page }) => {
  await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "legacy", provider: "github" } } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ status: 401, json: { error: "Sign in" } }));
  await page.goto(destination);
  await expect(page.getByRole("link", { name: "Sign in to continue" })).toBeVisible();
  await expect(page).toHaveURL(url => url.searchParams.get("addId") === selection.extension_id);
  expect(await page.evaluate(() => localStorage.getItem("guardrails:multi-scan:basket:legacy"))).toBeNull();
});

for (const mode of ["full", "replace"] as const) {
  test(`${mode} basket explains the release and never submits automatically`, async ({ page }) => {
    const existing = mode === "full"
      ? ["p.one", "p.two", "p.three", "p.four", "p.five"].map(extension_id => ({ extension_id }))
      : [{ extension_id: "publisher.tool", version: "1.0", registry: "vs-marketplace" }];
    await page.addInitScript(({ key, rows }) => localStorage.setItem(key, JSON.stringify(rows)), { key: basketKey, rows: existing });
    await page.route("**/api/auth/session", route => route.fulfill({ json: { user: { id: "account-one", provider: "github" } } }));
    await page.route("**/api/multi-scans/usage", route => route.fulfill({ json: { user_id: "account-one", used: 0, limit: 3, reset_at: "2026-12-25T00:00:00Z" } }));
    let posts = 0;
    await page.route("**/api/multi-scans", route => {
      if (route.request().method() === "POST") { expect(route.request().headers()["x-expected-user"]).toBe("account-one"); posts++; return route.fulfill({ status: 503, json: { error: "Test stop" } }); }
      return route.fulfill({ json: { batches: [] } });
    });
    await page.goto(destination);
    if (mode === "full") {
      await expect(page.getByRole("alert").filter({ hasText: "Publisher.Tool" })).toContainText("Publisher.Tool 1.2.3+build.4 (Open VSX) was not added");
      await expect(page.getByRole("button", { name: "Remove p.one" })).toBeVisible();
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), basketKey)).toEqual(existing);
    } else {
      await expect(page.getByRole("status").filter({ hasText: "Replaced" })).toContainText("Replaced publisher.tool 1.0 (VS Marketplace) with Publisher.Tool 1.2.3+build.4 (Open VSX)");
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), basketKey)).toEqual([selection]);
    }
    await expect(page).toHaveURL(url => !url.searchParams.has("addId"));
    expect(posts).toBe(0);
    await page.getByRole("button", { name: "Start batch" }).click();
    await expect.poll(() => posts).toBe(1);
  });
}

test("account provider controls preserve the nested release destination", async ({ page }) => {
  await page.route("**/api/auth/session?account=1", route => route.fulfill({ json: { user: null } }));
  await page.goto(`/account?next=${encodeURIComponent(destination)}`);
  await expect(page.getByRole("heading", { name: "Sign in to GuardRails" })).toBeVisible();
  for (const provider of ["github", "google"]) {
    await page.route(`**/api/auth/${provider}?*`, route => {
      expect(new URL(route.request().url()).searchParams.get("next")).toBe(destination);
      return route.fulfill({ status: 200, contentType: "text/plain", body: "Simulated provider handoff" });
    });
  }
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByText("Simulated provider handoff")).toBeVisible();
  await page.goto(`/account?next=${encodeURIComponent(destination)}`);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByText("Simulated provider handoff")).toBeVisible();
  await page.route("**/api/auth/email/request?*", route => {
    expect(new URL(route.request().url()).searchParams.get("next")).toBe(destination);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`/account?next=${encodeURIComponent(destination)}`);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("textbox", { name: "Email address" }).fill("reader@example.test");
  await page.getByRole("button", { name: "Email me a secure link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
});

test("signed-out GitHub.codespaces card resolves its public registry before sign-in", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync("public/registry-snapshot.json", "utf8"));
  const item = snapshot.inventory.items.find((row: { extension_id: string }) => row.extension_id === "GitHub.codespaces");
  expect(item).toBeTruthy();
  expect(item.registry).toBeUndefined();
  await page.route("**/api/auth/session*", route => route.fulfill({ json: { user: null } }));
  await page.route("**/api/multi-scans/usage", route => route.fulfill({ status: 401, json: { error: "Sign in" } }));
  await page.goto("/registry?filter=GitHub.codespaces");
  const card = page.locator("article").filter({ hasText: "GitHub.codespaces" });
  await expect(card).toHaveCount(1);
  const lookup = page.waitForResponse(response => new URL(response.url()).pathname === "/api/public/selection-registry");
  await card.getByRole("button", { name: "Sign in to add to batch" }).click();
  const response = await lookup;
  expect(response.status()).toBe(200);
  const params = new URL(response.url()).searchParams;
  expect(Object.fromEntries(params)).toEqual({ id: item.extension_id, version: item.version, scanId: item.scan_id, sha256: item.artifact_sha256 });
  await expect(page).toHaveURL(url => {
    const next = url.searchParams.get("next");
    if (url.pathname !== "/account" || !next) return false;
    const destination = new URL(next, url.origin);
    return destination.pathname === "/workspace/multi-scanning" && destination.searchParams.get("addId") === item.extension_id
      && destination.searchParams.get("addVersion") === item.version && destination.searchParams.get("addRegistry") === "vs-marketplace";
  });
});
