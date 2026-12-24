import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("server-only", () => ({}));
import { upsertStagingGithubUser } from "./cloudflarePrivate";

type Statement = { run(...args: string[]): unknown; get(...args: string[]): Record<string, unknown> | undefined };
type Sqlite = { exec(sql: string): void; prepare(sql: string): Statement; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
let db: Sqlite;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../d1/migrations/0003_private_guardrails.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO app_users(id,email,display_name,provider,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .run("github:100","owner@example.test","Owner","github","100","2026-09-28","2026-09-28");
  context.mockReturnValue({ env: { ABSCISSA_SCAN_DATA: { prepare: (sql: string) => ({
    bind: (...args: string[]) => ({
      run: async () => { db.prepare(sql).run(...args); return { results: [] }; },
      first: async () => db.prepare(sql).get(...args) || null,
    }),
  }) } } });
});
afterEach(() => { db.close(); context.mockReset(); });

it("uses the exact reviewer subject and refuses to overwrite a different account through an email collision", async () => {
  await expect(upsertStagingGithubUser({ subject: "200", email: "owner@example.test", displayName: "Imposter" })).rejects.toThrow();
  expect(db.prepare("SELECT email,display_name FROM app_users WHERE id=?").get("github:100")).toEqual({ email: "owner@example.test", display_name: "Owner" });
  expect(db.prepare("SELECT id FROM app_users WHERE id=?").get("github:200")).toBeUndefined();
  const result = await upsertStagingGithubUser({ subject: "200", email: "reviewer@example.test", displayName: "Reviewer" });
  expect(result.id).toBe("github:200");
  await expect(upsertStagingGithubUser({ subject: "200", email: "owner@example.test", displayName: "Conflict" })).rejects.toThrow();
  expect(db.prepare("SELECT email,display_name FROM app_users WHERE id=?").get("github:200")).toEqual({ email: "reviewer@example.test", display_name: "Reviewer" });
  expect((await upsertStagingGithubUser({ subject: "200", email: "reviewer-new@example.test", displayName: "New reviewer" })).id).toBe("github:200");
});
