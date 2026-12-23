import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";

type Sqlite = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    run(...args: unknown[]): { changes: number };
    all(...args: unknown[]): Record<string, unknown>[];
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
const migrations = new URL("../../d1/migrations/", import.meta.url);
const now = "2026-12-16T12:00:00.000Z";
const later = "2026-12-16T12:10:00.000Z";
let db: Sqlite;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  for (const id of ["alice", "bob"]) {
    db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run(id, id + "@example.org", id, now, now);
  }
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("job", "example.ext", "1.0.0", now, now);
  return () => db.close();
});

function batch(id = "batch", user = "alice", size = 5) {
  db.prepare(`INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run(id, user, "request-key", "a".repeat(64), size, now, now);
}

function item(id = "item", position = 1, extension = "example.ext", batchId = "batch") {
  db.prepare(`INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
    VALUES(?,?,?,?,?,?)`).run(id, batchId, extension, "1.0.0", "vs-marketplace", position);
}

function attempt(id = "a1", itemId = "item", number = 1, createsJob = 0) {
  db.prepare(`INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,created_at)
    VALUES(?,?,?,?,?,?)`).run(id, itemId, number, "job", createsJob, now);
}

function usage(day: string, used: number, bonus = 0, user = "alice") {
  db.prepare(`INSERT INTO app_scan_batch_usage(user_id,usage_date,batches_used,bonus_batches,created_at,updated_at)
    VALUES(?,?,?,?,?,?)`).run(user, day, used, bonus, now, now);
}

function reserve(slot: number) {
  return db.prepare(`UPDATE app_scan_batch_slots SET attempt_id=?,reserved_at=?,lease_expires_at=?,lease_token=?,updated_at=?
    WHERE slot_id=?`).run("a1", now, later, "lease-" + slot, now, slot).changes;
}

describe("multi-scan D1 migration", () => {
  it("starts with two free slots and no foreign key violations", () => {
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'app_scan_batch%' AND type='table'").all())
      .toHaveLength(5);
    expect(db.prepare("SELECT slot_id,attempt_id FROM app_scan_batch_slots ORDER BY slot_id").all())
      .toEqual([{ slot_id: 1, attempt_id: null }, { slot_id: 2, attempt_id: null }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("scopes request deduplication to a real account", () => {
    batch();
    batch("b2", "bob");
    expect(() => batch("duplicate")).toThrow(/UNIQUE/);
    expect(() => batch("orphan", "unknown")).toThrow(/FOREIGN KEY/);
  });

  it("rejects impossible batch totals and double-counted outcomes", () => {
    expect(() => batch("empty", "alice", 0)).toThrow(/CHECK/);
    expect(() => batch("large", "alice", 6)).toThrow(/CHECK/);
    expect(() => batch("fractional", "alice", 1.5)).toThrow(/CHECK|cannot store REAL/);
    batch("batch", "alice", 1);
    expect(() => db.exec("UPDATE app_scan_batches SET completed_items=1,failed_items=1")).toThrow(/CHECK/);
  });

  it("allows five distinct extensions and rejects duplicates, position collisions and a sixth item", () => {
    batch();
    item();
    expect(() => item("duplicate", 2, "Example.EXT")).toThrow(/UNIQUE/);
    expect(() => item("collision", 1, "example.other")).toThrow(/UNIQUE/);
    expect(() => item("fractional", 1.5, "example.other")).toThrow(/CHECK|cannot store REAL/);
    for (const n of [2, 3, 4, 5]) item("item" + n, n, "example.ext" + n);
    expect(() => item("six", 6, "example.six")).toThrow(/CHECK/);
  });

  it("keeps daily allowances independent and applies the cap with any bonus", () => {
    usage("2026-12-16", 3);
    usage("2026-12-16", 3, 0, "bob");
    usage("2026-12-17", 4, 1);
    expect(() => usage("2026-12-16", 0)).toThrow(/UNIQUE/);
    expect(() => usage("2026-12-18", 4)).toThrow(/CHECK/);
    expect(() => usage("2026-12-18", 5, 1)).toThrow(/CHECK/);
    expect(() => usage("2026-12-18", -1)).toThrow(/CHECK/);
    expect(() => usage("2026-12-18", 1.5)).toThrow(/CHECK|cannot store REAL/);
    expect(() => usage("2026-02-30", 1)).toThrow(/CHECK/);
    expect(() => usage("invalid", 1)).toThrow(/CHECK/);
  });

  it("bounds attempts per item and prevents another item's attempt becoming current", () => {
    batch();
    item();
    item("other", 2, "example.other");
    attempt();
    attempt("a2", "item", 2);
    attempt("a3", "item", 3);
    expect(() => attempt("duplicate")).toThrow(/UNIQUE/);
    expect(() => attempt("fractional", "item", 1.5)).toThrow(/CHECK|cannot store REAL/);
    expect(() => attempt("a4", "item", 4)).toThrow(/CHECK/);
    db.exec("UPDATE app_scan_batch_items SET current_attempt_id='a3' WHERE id='item'");
    expect(() => db.exec("UPDATE app_scan_batch_items SET current_attempt_id='a3' WHERE id='other'"))
      .toThrow(/FOREIGN KEY/);
  });

  it("keeps scanner job IDs distinct from stored report IDs", () => {
    batch();
    item();
    attempt();
    expect(() => db.exec("UPDATE app_scan_batch_items SET scan_id='job'")).toThrow(/FOREIGN KEY/);
    expect(() => db.exec("UPDATE app_scan_batch_attempts SET scan_id='job'")).toThrow(/FOREIGN KEY/);
    db.prepare(`INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at)
      VALUES(?,?,?,?,?,?,?)`).run("report", "job", "example.ext", "1.0.0", "b".repeat(64), "{}", now);
    db.exec("UPDATE app_scan_batch_items SET scan_id='report'");
    db.exec("UPDATE app_scan_batch_attempts SET scan_id='report'");
    db.exec("DELETE FROM app_scan_reports WHERE scan_id='report'");
    expect(db.prepare("SELECT scan_id FROM app_scan_batch_items").all()).toEqual([{ scan_id: null }]);
    expect(db.prepare("SELECT scan_id, scan_job_id FROM app_scan_batch_attempts").all())
      .toEqual([{ scan_id: null, scan_job_id: "job" }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("allows a shared job with a single originating attempt", () => {
    batch();
    batch("b2", "bob");
    item();
    item("other", 1, "example.ext", "b2");
    attempt("a1", "item", 1, 1);
    attempt("a2", "other");
    expect(() => db.exec("UPDATE app_scan_batch_attempts SET creates_job=1 WHERE id='a2'")).toThrow(/UNIQUE/);
  });

  it("protects occupied slots from duplicate reservations and cascading deletes", () => {
    batch();
    item();
    attempt();
    expect(() => db.exec("UPDATE app_scan_batch_slots SET attempt_id='a1' WHERE slot_id=1")).toThrow(/CHECK/);
    expect(reserve(1)).toBe(1);
    db.exec(readFileSync(new URL("0021_multi_scan_batches.sql", migrations), "utf8"));
    expect(db.prepare("SELECT slot_id, attempt_id FROM app_scan_batch_slots ORDER BY slot_id").all())
      .toEqual([{ slot_id: 1, attempt_id: "a1" }, { slot_id: 2, attempt_id: null }]);
    expect(() => reserve(2)).toThrow(/UNIQUE/);
    expect(() => db.exec("DELETE FROM app_scan_batches")).toThrow(/FOREIGN KEY/);
  });

  it("removes account-owned batch data while preserving the existing scan job", () => {
    batch();
    usage("2026-12-16", 1);
    item();
    attempt();
    db.exec("UPDATE app_scan_batch_items SET current_attempt_id='a1'");
    db.exec("DELETE FROM app_users WHERE id='alice'");
    for (const table of ["app_scan_batches", "app_scan_batch_items", "app_scan_batch_attempts", "app_scan_batch_usage"]) {
      expect(db.prepare("SELECT * FROM " + table).all()).toEqual([]);
    }
    expect(db.prepare("SELECT id FROM app_scan_jobs").all()).toEqual([{ id: "job" }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
