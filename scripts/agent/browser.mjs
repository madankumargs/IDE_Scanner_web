// The runner temporarily places this file beside the provider's test helpers.
import { chromium, expect, test } from "@playwright/test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createOperator } from "./operator-helper.ts";
import { approveReader, pairForWebsite } from "./pair-website.mjs";
import { restartExample } from "./restart-example.mjs";
import { browserOptions } from "../scripts/browser-options.mjs";
import { preparePilot } from "../scripts/prepare-pilot.mjs";
import { registeredCallback } from "../packages/runtime/local.mjs";

test("Abscissa saves a public investigation and restores it to the same agent in a clean browser", async ({
  page,
}) => {
  test.setTimeout(240000);
  const home = process.env.AGENT_TEST_SOCKET;
  const site = process.env.ABSCISSA_TEST_SITE;
  if (!site || !home || process.env.AGENT_TEST_HTTPS !== "1")
    throw new Error("Local rehearsal only");
  const host = "partner.example.org";
  const origin = "https://" + host;
  const callback = origin + "/auth/agent/callback";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const line = (name) =>
    page
      .locator(".ws-line")
      .filter({ has: button("Copy " + name) })
      .locator("code");
  await createOperator(page);
  await page.goto("/websites");
  await page.getByLabel("Application name").fill("Abscissa");
  await page.getByLabel("Callback URL").fill(callback);
  await button("Register application").click();
  await expect(line("TXT record name")).toHaveText("_agent." + host);
  const id = await line("client ID").innerText();
  await writeFile(
    join(home, "partner.txt"),
    await line("TXT value").innerText(),
  );
  await button("Check DNS").click();
  await expect(
    page.getByRole("heading", { name: "Domain verified" }),
  ).toBeVisible();
  const setup = await promisify(execFile)(
    process.execPath,
    ["packages/identity/client-setup.mjs", id, callback],
    { env: { ...process.env, AGENT_TEST_DB: "1", AGENT_TEST_HOME: home } },
  );
  await page.getByLabel("Public setup code").fill(setup.stdout.trim());
  await button("Connect website").click();
  await expect(
    page.getByRole("link", { name: "Pair a runtime" }),
  ).toBeVisible();
  const { runtime } = await pairForWebsite(page, home, /Abscissa · partner/);
  console.log(
    "Operator approved the site-bound installation after the local DNS fixture and key proof",
  );
  let issuer, website, browser;
  try {
    issuer = await restartExample("tests/worker-issuer.mjs", null, home);
    expect(await preparePilot(issuer.origin)).toBe(1);
    const start = () =>
      restartExample(join(site, "scripts/agent/site.mjs"), id, home);
    website = await start();
    expect(await registeredCallback(id)).toBe(callback);
    browser = await chromium.launch({
      channel: "chromium",
      args: [
        ...browserOptions().args,
        "--host-resolver-rules=MAP partner.example.org:443 127.0.0.1:4456",
      ],
    });
    const account = await browser.newPage();
    await account.goto(origin + "/account");
    await expect(
      account.getByRole("button", { name: "Continue with GitHub" }),
    ).toBeVisible();
    await expect(
      account.getByRole("button", { name: "Continue with Google" }),
    ).toBeVisible();
    await expect(
      account.getByRole("link", { name: "Continue with Agent" }),
    ).toHaveAttribute("href", "/auth/agent/start");
    await account.getByRole("button", { name: "Continue with email" }).click();
    await expect(account.locator('input[type="email"]')).toBeVisible();
    const status = await account.goto(origin + "/auth/agent/status");
    expect(status.status()).toBe(200);
    expect(await status.json()).toEqual({ enabled: true });
    await account.close();
    console.log(
      "Account page preserved personal login and rendered the agent link",
    );
    for (const visit of [1, 2]) {
      if (visit === 2) {
        await website.stop();
        website = await start();
      }
      const tab = await browser.newPage({
        viewport: { width: visit === 1 ? 1280 : 375, height: 840 },
      });
      tab.setDefaultTimeout(15000);
      await tab.goto(origin + "/account");
      const link = tab.getByRole("link", {
        name: "Continue with Agent",
        exact: true,
      });
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute("href", "/auth/agent/start");
      expect(await runtime.signIn(tab, id)).toBe("signed_in");
      await expect(
        tab.getByRole("heading", { name: "Investigations" }),
      ).toBeVisible();
      await expect(tab.locator("[data-agent-expiry] time")).toBeVisible();
      await expect(tab.getByRole("status")).toHaveText(visit - 1 + " saved");
      expect(
        await tab.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const save = tab.getByRole("button", { name: /^Save .*Nx Console/i });
      const remove = tab.getByRole("button", {
        name: /^Remove .*Nx Console/i,
      });
      if (visit === 1) {
        const post = tab.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url() === origin + "/auth/agent/save/nx-console-18-95-0",
        );
        await save.click();
        const saved = await post;
        expect(saved.request().headers().origin).toBe(origin);
        expect(saved.status()).toBe(303);
        await expect(remove).toBeVisible();
        await tab.reload();
        await expect(tab.getByRole("status")).toHaveText("1 saved");
      } else {
        await expect(remove).toBeVisible();
        await remove.click();
        await expect(save).toBeVisible();
        await expect(tab.getByRole("status")).toHaveText("0 saved");
      }
      await tab.getByRole("button", { name: "Sign out" }).click();
      await expect(tab).toHaveURL(origin + "/");
      await tab.goto(origin + "/workspace");
      await expect(tab.locator("[data-agent-session]")).toHaveCount(0);
      await tab.close();
      console.log(
        "Visit " +
          visit +
          " completed with agent sign-in, verified " +
          (visit === 1 ? "save" : "return and removal") +
          " and logout",
      );
    }
    await page.goto("/websites");
    // A separate operator enrolls without membership in the publisher workspace.
    const visitor = await browser.newPage({
      baseURL: "https://localhost:3210",
    });
    await createOperator(visitor, "Independent reader");
    const guestButton = (name) =>
      visitor.getByRole("button", { name, exact: true });
    const listing = "/api/visitors?host=" + host;
    expect((await visitor.request.get(listing)).status()).toBe(404);
    await button("Open visitor access").click();
    await expect(button("Close visitor access")).toBeVisible();
    expect(await (await visitor.request.get(listing)).json()).toEqual({
      id,
      host,
    });
    await visitor.goto("/console?visit=" + host);
    await guestButton("Create agent").click();
    await visitor.getByLabel("Agent name").fill("Independent reader");
    await visitor
      .getByRole("dialog")
      .getByRole("button", { name: "Create agent" })
      .click();
    await guestButton("Pair runtime for Independent reader").click();
    await visitor.getByLabel("Runtime name").fill("Visitor browser");
    await guestButton("Create pairing request").click();
    const guest = await approveReader(
      visitor,
      join(home, "independent-reader"),
    );
    const visit = async (client, target, expected) => {
      const tab = await browser.newPage();
      await tab.goto(origin);
      expect(await client.signIn(tab, target)).toBe(expected);
      if (expected === "signed_in") {
        await expect(
          tab.getByRole("heading", { name: "Investigations" }),
        ).toBeVisible();
      } else {
        await tab.goto(origin + "/workspace");
        await expect(tab.locator("[data-agent-session]")).toHaveCount(0);
      }
      return tab;
    };
    const guestTab = await visit(guest.runtime, host, "signed_in");
    await expect(guestTab.getByRole("status")).toHaveText("0 saved");
    await guestTab
      .getByRole("button", { name: "Save Nx Console 18.95.0" })
      .click();
    await expect(guestTab.getByRole("status")).toHaveText("1 saved");
    await guestTab.getByRole("button", { name: "Sign out" }).click();
    await guestTab.close();
    const publisher = await visit(runtime, id, "signed_in");
    await expect(publisher.getByRole("status")).toHaveText("0 saved");
    await publisher.close();
    const again = await visit(guest.runtime, host, "signed_in");
    await expect(again.getByRole("status")).toHaveText("1 saved");
    await again
      .getByRole("button", { name: "Remove Nx Console 18.95.0" })
      .click();
    await expect(again.getByRole("status")).toHaveText("0 saved");
    await again.close();
    console.log(
      "Independent enrollment, isolated lists and returning visitor passed",
    );
    await button("Close visitor access").click();
    await expect(button("Open visitor access")).toBeVisible();
    expect((await visitor.request.get(listing)).status()).toBe(404);
    await (await visit(guest.runtime, id, "denied")).close();
    await button("Open visitor access").click();
    await expect(button("Close visitor access")).toBeVisible();
    await (await visit(guest.runtime, host, "denied")).close();
    await button("Close visitor access").click();
    await expect(button("Open visitor access")).toBeVisible();
    await (await visit(runtime, id, "signed_in")).close();
    await visitor.close();
    console.log(
      "Visitor revocation survived reopening and preserved publisher access",
    );
    await button("Disable website").click();
    await button("Confirm disable").click();
    await expect.poll(() => registeredCallback(id)).toBeNull();
    const blocked = await browser.newPage();
    await blocked.goto(origin);
    expect(await runtime.signIn(blocked, id)).toBe("unavailable");
    await expect(blocked).toHaveURL(origin + "/");
    await blocked.goto(origin + "/workspace");
    await expect(blocked.locator("[data-agent-session]")).toHaveCount(0);
    await blocked.close();
    console.log("Disabled website blocked discovery and fresh agent sign-in");
  } finally {
    await browser?.close();
    await website?.stop();
    await issuer?.stop();
  }
});
