import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ fresh: vi.fn(), resolve: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflarePrivate", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/cloudflarePrivate")>()),
  privateDb: harness.fresh,
  previousScanDb: () => harness.resolve("previous"),
  legacyScanDb: () => harness.resolve("legacy"),
}));
import type { PrivateDatabase } from "./cloudflarePrivate";
import { sessionHash } from "./cloudflarePrivate";
import { createScanArchivePointer, readArchivedScanReport, type ExactScanIdentity, type ScanArchiveGeneration } from "./cloudflareScanArchive";
import { getCloudflareAuthorizedScanProduct, getCloudflareScanProduct, getCloudflarePublishedScanProduct, getCloudflareSourcePreview } from "./cloudflareDeepScan";

type Value = string | number | null;
type Row = Record<string, Value>;
type FixtureDb = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { get(...values: Value[]): Row | undefined; all(...values: Value[]): Row[]; run(...values: Value[]): unknown };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (name: string) => FixtureDb };
const migrations = [
  "0003_private_guardrails.sql", "0005_guest_deep_scan_trials.sql", "0011_scan_runner_status.sql",
  "0012_scan_publication_releases.sql", "0013_publication_accuracy_gate.sql", "0014_scan_report_previews.sql", "0015_scan_report_chunks.sql",
];
const ts = "2026-12-01T00:00:00.000Z";
const artifact = "d".repeat(64);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const guestToken = "fixture-guest-only-not-a-real-token";
const tables = ["app_users", "app_profiles", "app_sessions", "app_teams", "app_team_members", "app_team_state"];
let previous: FixtureDb, legacy: FixtureDb, fresh: FixtureDb;
let actualLoad: typeof import("./cloudflareReportJson")["readStoredReportJson"];
let expected: Record<string, ExactScanIdentity>;
function sqlite() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of migrations) db.exec(readFileSync(new URL(`../d1/migrations/${name}`, import.meta.url), "utf8"));
  return db;
}
function readD1(db: FixtureDb): PrivateDatabase {
  return { prepare: (sql: string) => ({
    bind: (...values: Value[]) => ({ first: async () => db.prepare(sql).get(...values) ?? null, all: async () => ({ results: db.prepare(sql).all(...values) }) }),
  }) } as unknown as PrivateDatabase;
}
function insert(db: FixtureDb, table: string, row: Row) {
  const names = Object.keys(row);
  // Synthetic fixture uses hard-coded table allowlist and columns read from
  // the schema, never arbitrary caller-supplied identifiers.
  if (!/^[a-z_][a-z0-9_]*$/.test(table) || names.some(n => !/^[a-z_][a-z0-9_]*$/.test(n))) throw new Error("Unexpected fixture table/column");
  db.prepare(`INSERT INTO ${table}(${names.join(",")}) VALUES(${names.map(() => "?").join(",")})`).run(...names.map(n => row[n]));
}
function addUser(db: FixtureDb, id: string, subject: string, email: string) {
  db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,email,subject,ts,ts);
}
function addReport(db: FixtureDb, scanId: string, purpose: string, owner?: string, chunked = false) {
  const id = { scan_id: scanId, extension_id: "fixture.example", version: "1.0.0", artifact_sha256: artifact };
  expected[scanId] = id;
  const job = `job-${scanId}`;
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,created_at,updated_at) VALUES(?,?,?,?,'complete',?,?)").run(job,id.extension_id,id.version,purpose,ts,ts);
  if (owner) db.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES(?,?,?)").run(job,owner,ts);
  const source = `const artifact = "${scanId}";`;
  const report = JSON.stringify({ metadata: { profile: "deep" }, extensions: [{
    extension_id:id.extension_id,version:id.version,artifact_identity:{ extension_id:id.extension_id,version:id.version,sha256:artifact },
    analysis_status:"complete",decision:"allow",analysis_coverage:{status:"complete",required_providers_complete:true,coverage_percent:100},
    artifact_inventory:{ files:[{ path:"src/a.js",sha256:sha(source),size_bytes:source.length }] },
  }]});
  const stored = chunked ? JSON.stringify({chunked:true,chunk_count:2,sha256:sha(report)}) : report;
  db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)").run(scanId,job,id.extension_id,id.version,artifact,stored,ts);
  if (chunked) {
    const q=db.prepare("INSERT INTO app_scan_report_chunks(scan_id,chunk_index,content) VALUES(?,?,?)");
    q.run(scanId,0,report.slice(0,30));q.run(scanId,1,report.slice(30));
  }
  db.prepare("INSERT INTO app_scan_report_previews(scan_id,path,content,content_sha256,created_at) VALUES(?,?,?,?,?)").run(scanId,"src/a.js",source,sha(source),ts);
  return report;
}
function mapMember(source: FixtureDb, userId: string) {
  const who = source.prepare("SELECT provider,provider_subject FROM app_users WHERE id=?").get(userId);
  if (!who) return null;
  return fresh.prepare("SELECT id FROM app_users WHERE provider=? AND provider_subject=?").get(who.provider,who.provider_subject)?.id ?? null;
}
async function copyReport(source: FixtureDb, generation: ScanArchiveGeneration, scanId: string) {
  const row = source.prepare("SELECT * FROM app_scan_reports WHERE scan_id=?").get(scanId);
  if (!row) throw new Error("Missing source metadata");
  const job=source.prepare("SELECT * FROM app_scan_jobs WHERE id=?").get(row.job_id);
  if (!job) throw new Error("Missing source job metadata");
  const raw=await actualLoad(scanId,String(row.report_json),readD1(source));
  if (!raw) throw new Error("Missing source report");
  const pointer=createScanArchivePointer(generation,expected[scanId],raw);
  const existing=fresh.prepare("SELECT scan_id FROM app_scan_reports WHERE scan_id=?").get(scanId);
  if (existing || fresh.prepare("SELECT id FROM app_scan_jobs WHERE id=?").get(row.job_id)) throw new Error("Archive identity collision");
  insert(fresh,"app_scan_jobs",{...job,requested_by:job.requested_by ? mapMember(source,String(job.requested_by)) : null});
  insert(fresh,"app_scan_reports",{...row,report_json:JSON.stringify(pointer)});
  for(const access of source.prepare("SELECT * FROM app_scan_job_subscribers WHERE job_id=?").all(row.job_id)){
    const id=mapMember(source,String(access.user_id));
    if(id)insert(fresh,"app_scan_job_subscribers",{...access,user_id:id});
  }
  for(const access of source.prepare("SELECT * FROM app_guest_scan_access WHERE job_id=?").all(row.job_id))insert(fresh,"app_guest_scan_access",access);
}
beforeEach(async () => {
  actualLoad=(await vi.importActual<typeof import("./cloudflareReportJson")>("./cloudflareReportJson")).readStoredReportJson;
  previous=sqlite();legacy=sqlite();fresh=sqlite();expected={};
  addUser(previous,"member","member-subject","new@fixture.invalid");
  addUser(previous,"other","other-subject","old@fixture.invalid");
  addUser(legacy,"legacy-member","member-subject","old@fixture.invalid");
  previous.prepare("INSERT INTO app_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(sessionHash("fixture-session"),"member",ts,ts);
  previous.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES('fixture-team','Fixture','fixture','member',?)").run(ts);
  const teamState=JSON.stringify({decisions:[{scan_id:"previous-public"}],monitors:[{extension_id:"fixture.example"}]});
  previous.prepare("INSERT INTO app_team_state(team_id,state_json,updated_at) VALUES('fixture-team',?,?)").run(teamState,ts);
  addReport(previous,"previous-public","public_intelligence",undefined,true);
  addReport(previous,"previous-private","user_request","member");
  addReport(legacy,"legacy-private","user_request","legacy-member",true);
  addReport(legacy,"legacy-guest","guest_trial");
  addReport(legacy,"legacy-unpublished","public_intelligence");
  legacy.prepare("INSERT INTO app_guest_scan_access(job_id,token_hash,trial_key,created_at) VALUES('job-legacy-guest',?,'fixture-trial',?)").run(sessionHash(guestToken),ts);
  previous.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,activated_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES('fixture-release','fixture','fixture','fixture','fixture',1,1,1,?,?,'fixture','1',?)").run(ts,ts,artifact);
  previous.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES('fixture-release','previous-public','fixture.example','1.0.0',?)").run(artifact);
  // Copy current account state only into a schema created by ordinary
  // migrations, preserving constraints. Old account IDs are resolved through
  // provider/subject; an old email must not grant a new user's access.
  for(const table of tables)for(const row of previous.prepare(`SELECT * FROM ${table}`).all())insert(fresh,table,row);
  for(const scanId of ["previous-public","previous-private"])await copyReport(previous,"previous",scanId);
  for(const scanId of ["legacy-private","legacy-guest","legacy-unpublished"])await copyReport(legacy,"legacy",scanId);
  for(const row of previous.prepare("SELECT * FROM app_scan_publication_releases").all())insert(fresh,"app_scan_publication_releases",row);
  for(const row of previous.prepare("SELECT * FROM app_scan_publication_release_reports").all())insert(fresh,"app_scan_publication_release_reports",row);
  previous.exec("PRAGMA query_only=ON");legacy.exec("PRAGMA query_only=ON");
  harness.fresh.mockReset().mockReturnValue(readD1(fresh));
  harness.resolve.mockReset().mockImplementation((generation: ScanArchiveGeneration)=>readD1(generation==="previous"?previous:legacy));
});
afterEach(()=>{vi.unstubAllEnvs();fresh.close();previous.close();legacy.close()});

describe("isolated two-archive to fresh metadata generation rehearsal",()=>{
  it("keeps account state, manifest, exact reports and historical subscriber/guest permissions without copying report chunks",async()=>{
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM app_scan_report_chunks").get()?.count).toBe(0);
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM app_scan_report_previews").get()?.count).toBe(0);
    expect(fresh.prepare("SELECT state_json FROM app_team_state WHERE team_id='fixture-team'").get()).toEqual(previous.prepare("SELECT state_json FROM app_team_state WHERE team_id='fixture-team'").get());
    expect(fresh.prepare("SELECT token_hash,user_id FROM app_sessions").get()).toEqual(previous.prepare("SELECT token_hash,user_id FROM app_sessions").get());
    expect(await getCloudflareScanProduct("fixture.example","1.0.0","previous-public",true)).toMatchObject({scan:{id:"previous-public",artifact_sha256:artifact}});
    expect(await getCloudflarePublishedScanProduct("fixture.example","1.0.0","previous-public")).toMatchObject({scan:{id:"previous-public",artifact_sha256:artifact}});
    harness.resolve.mockClear();
    expect(await getCloudflareScanProduct("fixture.example","1.0.0","legacy-unpublished",true)).toBeNull();
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-private","other")).toBeNull();
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-guest",undefined,"wrong-token")).toBeNull();
    expect(harness.resolve).not.toHaveBeenCalled();
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-private","member")).toMatchObject({scan:{id:"legacy-private",artifact_sha256:artifact}});
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","previous-private","member")).toMatchObject({scan:{id:"previous-private"}});
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-guest",undefined,guestToken)).toMatchObject({scan:{id:"legacy-guest"}});
    expect(await getCloudflareSourcePreview("fixture.example","1.0.0","legacy-private","src/a.js",artifact)).toMatchObject({content:"const artifact = \"legacy-private\";"});
    harness.resolve.mockClear();
    expect(await getCloudflareSourcePreview("fixture.example","1.0.0","legacy-private","src/a.js","e".repeat(64))).toBeNull();
    expect(harness.resolve).not.toHaveBeenCalled();
  });
  it("refuses ambiguous historical IDs and missing configured generations when primary metadata is absent",async()=>{
    fresh.prepare("DELETE FROM app_scan_reports WHERE scan_id='legacy-private'").run();
    fresh.prepare("DELETE FROM app_scan_job_subscribers WHERE job_id='job-legacy-private'").run();
    fresh.prepare("DELETE FROM app_scan_jobs WHERE id='job-legacy-private'").run();
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-private","member")).toMatchObject({scan:{id:"legacy-private"}});
    vi.stubEnv("ABSCISSA_FRESH_SCAN_GENERATION","1");
    harness.resolve.mockImplementation((generation:ScanArchiveGeneration)=>generation==="legacy"?readD1(legacy):null);
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-private","member")).toBeNull();
    harness.resolve.mockImplementation((generation:ScanArchiveGeneration)=>readD1(generation==="legacy"?legacy:previous));
    previous.exec("PRAGMA query_only=OFF");
    addReport(previous,"legacy-private","user_request","member");
    previous.exec("PRAGMA query_only=ON");
    expect(await getCloudflareAuthorizedScanProduct("fixture.example","1.0.0","legacy-private","member")).toBeNull();
  });
  it("rejects mismatched archive pointers, identity collisions and backend failures without fallback",async()=>{
    const pointer=String(fresh.prepare("SELECT report_json FROM app_scan_reports WHERE scan_id='legacy-private'").get()?.report_json);
    expect(await readArchivedScanReport(pointer,{...expected["legacy-private"],artifact_sha256:"e".repeat(64)},harness.resolve,actualLoad)).toBeNull();
    expect(harness.resolve).not.toHaveBeenCalled();
    const wrong={...JSON.parse(pointer),generation:"previous"};
    expect(await readArchivedScanReport(JSON.stringify(wrong),expected["legacy-private"],harness.resolve,actualLoad)).toBeNull();
    expect(harness.resolve).toHaveBeenCalledTimes(1);
    expect(harness.resolve).toHaveBeenCalledWith("previous");
    await expect(copyReport(legacy,"legacy","legacy-private")).rejects.toThrow(/collision/);
    const corrupted={...JSON.parse(pointer),report_sha256:"e".repeat(64)};
    expect(await readArchivedScanReport(JSON.stringify(corrupted),expected["legacy-private"],harness.resolve,actualLoad)).toBeNull();
    harness.resolve.mockImplementation(()=>{throw new Error("fixture unavailable")});
    await expect(readArchivedScanReport(pointer,expected["legacy-private"],harness.resolve,actualLoad)).rejects.toThrow("fixture unavailable");
  });
});
