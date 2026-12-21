import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { retentionReview } from "./scan-retention-review.mjs";

const build = "a".repeat(40);
const cutoff = "2026-12-16";
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE app_scan_reports(scan_id TEXT PRIMARY KEY,job_id TEXT,extension_id TEXT,version TEXT,artifact_sha256 TEXT,created_at TEXT);
    CREATE TABLE app_scan_jobs(id TEXT PRIMARY KEY,scan_purpose TEXT,status TEXT,expected_scanner_build TEXT,created_at TEXT);
    CREATE TABLE app_scan_publication_release_reports(release_id TEXT,scan_id TEXT,extension_id TEXT,version TEXT,artifact_sha256 TEXT,PRIMARY KEY(release_id,scan_id));
    CREATE TABLE app_scan_publication_releases(id TEXT PRIMARY KEY,active INTEGER);
    CREATE TABLE app_team_badges(scan_id TEXT,scan_job_id TEXT);
    CREATE TABLE app_report_notices(scan_id TEXT);
    CREATE TABLE app_quality_cases(scan_id TEXT);
    CREATE TABLE app_guest_scan_access(job_id TEXT);
    CREATE TABLE app_scan_job_subscribers(job_id TEXT);
    CREATE TABLE app_scan_batch_items(scan_id TEXT);
    CREATE TABLE app_scan_batch_attempts(scan_id TEXT,scan_job_id TEXT);
    INSERT INTO app_scan_publication_releases VALUES('active',1);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1500)
    INSERT INTO app_scan_jobs SELECT i,'public_intelligence','complete',CASE WHEN i<=250 THEN '${build}' ELSE '${"b".repeat(40)}' END,'2026-12-14' FROM n;
    INSERT INTO app_scan_reports SELECT id,id,'Tool.'||((id-1)%250),'1',printf('%064d',1),created_at FROM app_scan_jobs;
    INSERT INTO app_scan_publication_release_reports SELECT 'active',scan_id,extension_id,version,artifact_sha256 FROM app_scan_reports WHERE cast(scan_id as integer)<=250;
  `);
  db.exec(readFileSync("d1/migrations/0022_release_lookup.sql", "utf8"));
  return db;
}

it("counts only unreferenced older public duplicates with a matching live artifact", () => {
  const db = fixture();
  const q = db.prepare(retentionReview());
  const count = () => q.get(build, cutoff).eligible;
  expect(count()).toBe(1250);
  db.exec(`
    INSERT INTO app_team_badges VALUES('251',NULL),(NULL,'252');
    INSERT INTO app_quality_cases VALUES('253');
    INSERT INTO app_report_notices VALUES('254');
    INSERT INTO app_guest_scan_access VALUES('255');
    INSERT INTO app_scan_job_subscribers VALUES('256');
    INSERT INTO app_scan_batch_items VALUES('257');
    INSERT INTO app_scan_batch_attempts VALUES('258','259');
    INSERT INTO app_scan_publication_release_reports VALUES('historic','260','x','1','x');
    UPDATE app_scan_jobs SET scan_purpose='user_request' WHERE id='261';
    UPDATE app_scan_jobs SET status='pending' WHERE id='262';
    UPDATE app_scan_jobs SET created_at='2026-12-18' WHERE id='263';
    UPDATE app_scan_reports SET artifact_sha256=printf('%064d',2) WHERE scan_id='264';
  `);
  expect(count()).toBe(1236);
  db.exec("UPDATE app_scan_publication_releases SET active=0");
  expect(count()).toBe(0);
  db.close();
});

it("builds independent reference sets and uses the single-extension index", () => {
  const db = fixture();
  const plan = (sql, ...args) =>
    db
      .prepare("EXPLAIN QUERY PLAN " + sql)
      .all(...args)
      .map((r) => r.detail)
      .join("\n");
  expect(plan(retentionReview(), build, cutoff)).not.toMatch(/CORRELATED/);
  const sql = readFileSync("lib/cloudflareDeepScan.ts", "utf8")
    .split("const releaseMembers =")[1]
    .split("\x60")[1];
  expect(plan(sql, "active", "tool.10")).toMatch(
    /SEARCH member USING INDEX app_release_extension_lookup/,
  );
  const stmt = db.prepare(sql);
  expect(stmt.all("active", "tool.10")).toHaveLength(1);
  expect(stmt.all("inactive", "tool.10")).toHaveLength(0);
  db.exec(
    "UPDATE app_scan_reports SET artifact_sha256='changed' WHERE scan_id='11'",
  );
  expect(stmt.all("active", "tool.10")).toHaveLength(0);
  db.close();
});
