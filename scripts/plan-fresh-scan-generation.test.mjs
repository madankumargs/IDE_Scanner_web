import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planFreshScanGeneration } from "./plan-fresh-scan-generation.mjs";

const { DatabaseSync }=createRequire(import.meta.url)("node:sqlite");
const migrations=["0003_private_guardrails.sql","0005_guest_deep_scan_trials.sql","0011_scan_runner_status.sql","0012_scan_publication_releases.sql","0013_publication_accuracy_gate.sql","0014_scan_report_previews.sql","0015_scan_report_chunks.sql"];
const ts="2026-12-01T00:00:00.000Z", digest="a".repeat(64);
let previous,legacy,fresh;
function db(){
  const conn=new DatabaseSync(":memory:");
  for(const migration of migrations)conn.exec(readFileSync(new URL(`../d1/migrations/${migration}`,import.meta.url),"utf8"));
  return conn;
}
function user(conn,id,subject,email){conn.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,email,subject,ts,ts)}
function report(conn,scanId,jobId,ext,purpose){
  conn.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,created_at,updated_at) VALUES(?,?,?,?,'complete',?,?)").run(jobId,ext,"1.0.0",purpose,ts,ts);
  conn.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)").run(scanId,jobId,ext,"1.0.0",digest,"{\"fixture\":true}",ts);
}
function lock(){for(const conn of [previous,legacy,fresh])conn.exec("PRAGMA query_only=ON")}
beforeEach(()=>{
  previous=db();legacy=db();fresh=db();
  user(previous,"current-private-id","same-provider-subject","current-secret@example.invalid");
  user(legacy,"legacy-private-id","same-provider-subject","legacy-secret@example.invalid");
  report(previous,"current-public-scan","current-job","fixture.public","public_intelligence");
  report(legacy,"legacy-private-scan","legacy-job","fixture.private","user_request");
  legacy.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES('legacy-job','legacy-private-id',?)").run(ts);
  previous.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES('private-release-id','fixture','fixture','fixture','fixture',1,1,1,?,'fixture','1',?)").run(ts,digest);
  previous.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES('private-release-id','current-public-scan','fixture.public','1.0.0',?)").run(digest);
});
afterEach(()=>{previous.close();legacy.close();fresh.close()});

describe("read-only fresh generation preflight",()=>{
  it("refuses writable connections, then counts only and fingerprints a valid rollback manifest",()=>{
    expect(()=>planFreshScanGeneration(previous,legacy,fresh)).toThrow(/query-only/);
    lock();
    const plan=planFreshScanGeneration(previous,legacy,fresh);
    expect(plan).toMatchObject({status:"READY_FOR_OPERATOR_REVIEW",activation_authorized:false,unknown_table_count:0,schema_mismatches:[],collision_counts:{reports:{total:0},jobs:{total:0}},subscriber_mapping_counts:{legacy_acl_rows:1,unresolved_legacy_subscribers:0},rollback_pointer_fingerprints:{valid:true,active_releases:1,expected_members:1,actual_members:1}});
    expect(plan.rollback_pointer_fingerprints.manifest_sha256).toMatch(/^[a-f0-9]{64}$/);
    const text=JSON.stringify(plan);
    for(const secret of ["current-private-id","legacy-private-id","current-secret@example.invalid","legacy-secret@example.invalid","same-provider-subject","legacy-private-scan","private-release-id","fixture.private"])expect(text).not.toContain(secret);
    expect(previous.prepare("PRAGMA query_only").get().query_only).toBe(1);
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM app_scan_reports").get().count).toBe(0);
  });
  it("blocks unknown schema, missing target contracts, overlapping IDs, unmapped ACL and running jobs",()=>{
    previous.exec("CREATE TABLE app_unknown_private_state(id TEXT PRIMARY KEY)");
    fresh.exec("ALTER TABLE app_scan_reports ADD COLUMN new_required TEXT NOT NULL");
    // Duplicated job/report identifiers in the two archives must not be resolved by guessing.
    report(legacy,"current-public-scan","current-job","fixture.other","guest_trial");
    user(legacy,"unknown-user","unresolved-subject","unknown@example.invalid");
    legacy.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES('current-job','unknown-user',?)").run(ts);
    legacy.prepare("INSERT INTO app_guest_scan_access(job_id,token_hash,trial_key,created_at) VALUES('current-job','not-a-hash','fixture',?)").run(ts);
    previous.prepare("UPDATE app_scan_jobs SET status='running' WHERE id='current-job'").run();
    user(fresh,"target-existing","target-subject","target@example.invalid");
    lock();
    const plan=planFreshScanGeneration(previous,legacy,fresh);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.activation_authorized).toBe(false);
    expect(plan.unknown_table_count).toBe(1);
    expect(plan.schema_mismatches.some(row=>row.table==="app_scan_reports"&&row.new_required_columns===1)).toBe(true);
    expect(plan.collision_counts).toMatchObject({reports:{total:1,conflicting_identity:1},jobs:{total:1,conflicting_identity:1}});
    expect(plan.subscriber_mapping_counts.unresolved_legacy_subscribers).toBe(1);
    expect(plan.guest_acl_counts.legacy.invalid).toBe(1);
    expect(plan.queue_counts.previous_running).toBe(1);
    expect(plan.fresh_nonempty_tables).toContainEqual({table:"app_users",rows:1});
  });
  it("blocks an active release whose manifest count or artifact identity no longer matches",()=>{
    previous.prepare("UPDATE app_scan_publication_release_reports SET artifact_sha256=?").run("b".repeat(64));
    lock();
    const plan=planFreshScanGeneration(previous,legacy,fresh);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.rollback_pointer_fingerprints).toMatchObject({valid:false,actual_members:1,invalid_members:1});
  });
});
