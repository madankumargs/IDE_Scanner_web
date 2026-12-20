import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { onTestFinished } from "vitest";
import type { PrivateDatabase } from "../cloudflarePrivate";

type Row = Record<string, unknown>;
type Sqlite = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    run(...args: unknown[]): { changes: number };
    all(...args: unknown[]): Row[];
    get(...args: unknown[]): Row | undefined;
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => Sqlite };

export function testDatabase() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const migrations = new URL("../../d1/migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter(n => n.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  db.exec("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES ('alice','a','alice','t','t'), ('bob','b','bob','t','t')");
  function prepare(query: string, args: unknown[] = []) {
    const execute = () => {
      const results = db.prepare(query).all(...args);
      return { results, success: true, meta: db.prepare("SELECT changes() AS changes").get() };
    };
    return { bind: (...values: unknown[]) => prepare(query, values), execute,
      all: async () => execute(), run: async () => execute(), first: async () => db.prepare(query).get(...args) ?? null };
  }
  const binding = {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      db.exec("BEGIN");
      try {
        const results = statements.map(s => s.execute());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as PrivateDatabase;
  return { db, binding };
}
