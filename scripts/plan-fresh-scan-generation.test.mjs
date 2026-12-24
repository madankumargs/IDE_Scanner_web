import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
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
    const plan=planFreshScanGeneration(previous,legacy,fresh,{schemaMode:"core_fixture"});
    expect(plan).toMatchObject({status:"CORE_FIXTURE_ONLY",schema_scope:"core_fixture_only",full_schema_verified:false,activation_authorized:false,unknown_table_count:0,schema_mismatches:[],collision_counts:{reports:{total:0},jobs:{total:0}},subscriber_mapping_counts:{legacy_acl_rows:1,unresolved_legacy_subscribers:0},rollback_pointer_fingerprints:{valid:true,active_releases:1,expected_members:1,actual_members:1}});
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
    const plan=planFreshScanGeneration(previous,legacy,fresh,{schemaMode:"core_fixture"});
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
    const plan=planFreshScanGeneration(previous,legacy,fresh,{schemaMode:"core_fixture"});
    expect(plan.status).toBe("BLOCKED");
    expect(plan.rollback_pointer_fingerprints).toMatchObject({valid:false,actual_members:1,invalid_members:1});
  });
});



it("core-only fixtures cannot accidentally claim full-schema readiness",()=>{
  lock();
  const full=planFreshScanGeneration(previous,legacy,fresh);
  expect(full).toMatchObject({status:"BLOCKED",schema_scope:"full_ordinary_schema",full_schema_verified:false,activation_authorized:false});
  expect(full.full_schema_mismatches.some(row=>row.table==="app_admin_members"&&row.kind==="missing_target_table")).toBe(true);
});

it("checks explicit unique index collation rather than column names only",()=>{
  previous.exec("CREATE UNIQUE INDEX fixture_unique ON app_users(email COLLATE NOCASE)");
  fresh.exec("CREATE UNIQUE INDEX fixture_unique ON app_users(email COLLATE BINARY)");
  lock();
  const plan=planFreshScanGeneration(previous,legacy,fresh,{schemaMode:"core_fixture"});
  expect(plan.status).toBe("BLOCKED");
  expect(plan.schema_mismatches).toContainEqual(expect.objectContaining({table:"app_users",missing_unique_indexes:1,new_unique_indexes:1}));
});
// All checked-in D1 migrations, not just the original scanner subset. The
// separate fresh-generation script is indexes only and intentionally adds no
// account state. Every database and identity below is synthetic and in memory.
function fullDb(target=false){
  const conn=new DatabaseSync(":memory:");
  const root=new URL("../d1/migrations/",import.meta.url);
  for(const migration of readdirSync(root).filter(file=>file.endsWith(".sql")).sort())conn.exec(readFileSync(new URL(migration,root),"utf8"));
  if(target)conn.exec(readFileSync(new URL("../d1/fresh-scan-generation/001-metadata-indexes.sql",import.meta.url),"utf8"));
  return conn;
}
function rehearsal(action){
  const current=fullDb(),archive=fullDb(),target=fullDb(true);
  try{
    user(current,"fixture-current-user","fixture-provider-subject","fixture-current@example.invalid");
    user(archive,"fixture-archive-user","fixture-provider-subject","fixture-archive@example.invalid");
    report(current,"fixture-current-scan","fixture-current-job","fixture.current","public_intelligence");
    report(archive,"fixture-archive-scan","fixture-archive-job","fixture.archive","user_request");
    archive.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES('fixture-archive-job','fixture-archive-user',?)").run(ts);
    current.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES('fixture-release','fixture','fixture','fixture','fixture',1,1,1,?,'fixture','1',?)").run(ts,digest);
    current.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES('fixture-release','fixture-current-scan','fixture.current','1.0.0',?)").run(digest);
    action(current,archive,target);
  }finally{current.close();archive.close();target.close()}
}
function fullPlan(current,archive,target){
  for(const conn of [current,archive,target])conn.exec("PRAGMA query_only=ON");
  return planFreshScanGeneration(current,archive,target);
}
function leaseBatch(conn,userId){
  conn.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,requested_by,created_at,updated_at) VALUES('fixture-queued-job','fixture.queue','1.0.0','user_request','queued',?,?,?)").run(userId,ts,ts);
  conn.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES('fixture-queued-job',?,?)").run(userId,ts);
  conn.prepare("INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,status,total_items,created_at,updated_at) VALUES('fixture-batch',?,'fixture-request','fixture-request-hash','running',1,?,?)").run(userId,ts,ts);
  conn.prepare("INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position,status,attempt_count) VALUES('fixture-item','fixture-batch','fixture.queue','1.0.0','vs-marketplace',1,'reserved',1)").run();
  conn.prepare("INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,status,created_at) VALUES('fixture-attempt','fixture-item',1,'fixture-queued-job',1,'reserved',?)").run(ts);
  conn.prepare("UPDATE app_scan_batch_items SET current_attempt_id='fixture-attempt' WHERE id='fixture-item'").run();
  conn.prepare("UPDATE app_scan_batch_slots SET attempt_id='fixture-attempt',reserved_at=?,lease_expires_at=?,lease_token='fixture-lease-secret',updated_at=? WHERE slot_id=1").run(ts,"2026-12-01T00:05:00.000Z",ts);
}

describe("full schema migration disposition",()=>{
  it("recognizes all real schema tables and permits only the exact two newly seeded idle slots",()=>{
    rehearsal((current,archive,target)=>{
      // Historical registry and feedback rows are explicitly retained in
      // their source; no public catalog or private feedback is copied.
      archive.prepare("INSERT INTO registry_sections(section,generated_at,payload) VALUES('catalog',?,'fixture-old-catalog')").run(ts);
      archive.prepare("INSERT INTO feedback_submissions(id,category,message,contact_email,requester_hash,created_at) VALUES('fixture-feedback','bug','fixture-private-message','fixture-private-contact@example.invalid','fixture-requester',?)").run(ts);
      // Archive residue must not be revived as current writer work.
      leaseBatch(archive,"fixture-archive-user");
      const plan=fullPlan(current,archive,target);
      expect(plan).toMatchObject({status:"READY_FOR_OPERATOR_REVIEW",schema_scope:"full_ordinary_schema",full_schema_verified:true,full_schema_expected_tables:57,activation_authorized:false,unknown_table_count:0,schema_mismatches:[],operator_review_tables:[],fresh_nonempty_tables:[],fresh_schema_seeds:{present:true,accepted:true,rows:2,schema_valid:true},batch_queue_counts:{previous:{valid:true,occupied_slots:0,slot_count:2},legacy:{valid:true,occupied_slots:1,running_batches:1}}});
      expect(plan.table_counts).toContainEqual(expect.objectContaining({table:"registry_sections",legacy_rows:1,classification:"retain_public_registry_archive_separate_binding"}));
      expect(plan.table_counts).toContainEqual(expect.objectContaining({table:"feedback_submissions",legacy_rows:1,classification:"retain_private_feedback_archive_operator_review"}));
      const output=JSON.stringify(plan);
      for(const secret of ["fixture-private-message","fixture-private-contact@example.invalid","fixture-old-catalog","fixture-lease-secret","fixture-provider-subject"])expect(output).not.toContain(secret);
    });
  });

  it("requires explicit operator disposition for scoped credentials, admin/analytics, outbound and agent evidence",()=>{
    rehearsal((current,archive,target)=>{
      current.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES('fixture-team','fixture','fixture','fixture-current-user',?)").run(ts);
      current.prepare("INSERT INTO app_workspace_api_keys(id,team_id,label,key_prefix,key_hash,created_by,created_at) VALUES('fixture-key','fixture-team','fixture','fixture-key-prefix',?,'fixture-current-user',?)").run("a".repeat(63)+"f",ts);
      current.prepare("INSERT INTO app_oauth_clients(client_id,redirect_uris_json,created_at) VALUES('fixture-client','[]',?)").run(ts);
      current.prepare("INSERT INTO app_oauth_authorization_codes(code_hash,client_id,user_id,redirect_uri,scope,resource,code_challenge,expires_at,created_at) VALUES(?,'fixture-client','fixture-current-user','https://example.invalid','fixture','fixture','fixture-pkce',?,?)").run("c".repeat(64),ts,ts);
      current.prepare("INSERT INTO app_oauth_access_tokens(token_hash,client_id,user_id,scope,resource,expires_at,created_at) VALUES(?,'fixture-client','fixture-current-user','fixture','fixture',?,?)").run("d".repeat(64),ts,ts);
      current.prepare("INSERT INTO app_oauth_refresh_tokens(token_hash,client_id,user_id,scope,resource,expires_at,created_at) VALUES(?,'fixture-client','fixture-current-user','fixture','fixture',?,?)").run("e".repeat(64),ts,ts);
      current.prepare("INSERT INTO app_admin_members(user_id,role,updated_by,updated_at) VALUES('fixture-current-user','administrator','fixture-current-user',?)").run(ts);
      current.prepare("INSERT INTO app_admin_audit(id,actor_id,action,subject,outcome,details_json,occurred_at) VALUES('fixture-audit','fixture-current-user','fixture','fixture','applied','fixture-private-audit',?)").run(ts);
      current.prepare("INSERT INTO app_analytics_events(id,occurred_at,name,session_id) VALUES('fixture-event',?,'fixture','fixture-private-session')").run(ts);
      current.prepare("INSERT INTO app_social_posts(id,title,caption,hashtags_json,slides_json,facts_json,state,artifact_hash,created_by,created_at,updated_at) VALUES('fixture-post','fixture-title','fixture-private-draft','[]','[]','[]','unknown','fixture-artifact','fixture-current-user',?,?)").run(ts,ts);
      archive.prepare("INSERT INTO app_agent_reports(id,created_at,updated_at,agent_json,summary_json,report_json,report_chunk_count) VALUES('fixture-agent',1,1,'{}','{}','{}',1)").run();
      archive.prepare("INSERT INTO app_agent_report_chunks(report_id,chunk_index,content) VALUES('fixture-agent',0,'fixture-private-agent-body')").run();
      const plan=fullPlan(current,archive,target);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.activation_authorized).toBe(false);
      expect(plan.unknown_table_count).toBe(0);
      expect(plan.operator_review_tables.map(row=>row.table)).toEqual(expect.arrayContaining(["app_workspace_api_keys","app_oauth_clients","app_oauth_authorization_codes","app_oauth_access_tokens","app_oauth_refresh_tokens","app_admin_members","app_admin_audit","app_analytics_events","app_social_posts","app_agent_reports","app_agent_report_chunks"]));
      const output=JSON.stringify(plan);
      for(const secret of ["fixture-private-draft","fixture-private-session","fixture-private-audit","fixture-private-agent-body","fixture-key-prefix","fixture-pkce","d".repeat(64),"e".repeat(64)])expect(output).not.toContain(secret);
    });
  });

  it("blocks unsettled current queue/leases and unresolved exact correction/review references",()=>{
    rehearsal((current,archive,target)=>{
      leaseBatch(current,"fixture-current-user");
      current.prepare("INSERT INTO app_report_notices(scan_id,extension_id,version,artifact_sha256,state,public_note,updated_by,updated_at) VALUES('fixture-current-scan','fixture.current','1.0.0',?,'withdrawn','fixture-notice','fixture-current-user',?)").run("b".repeat(64),ts);
      current.prepare("INSERT INTO app_quality_cases(id,scan_id,extension_id,release_version,rule_id,label,rationale,evidence_url,last_review_id,updated_by,updated_at) VALUES('fixture-case','fixture-archive-scan','fixture.archive','1.0.0','fixture-rule','disputed','fixture-rationale','https://example.invalid','fixture-missing-review','fixture-current-user',?)").run(ts);
      const plan=fullPlan(current,archive,target);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.queue_counts.previous_queued).toBe(1);
      expect(plan.batch_queue_counts.previous).toMatchObject({running_batches:1,active_items:1,active_attempts:1,occupied_slots:1});
      expect(plan.report_link_counts).toMatchObject({notices:1,invalid_notice_links:1,quality_cases:1,invalid_quality_case_links:0,invalid_review_pointers:1});
      expect(plan.blockers.join(" ")).toMatch(/Current queued or running jobs/);
      expect(plan.blockers.join(" ")).toMatch(/nonterminal batches/);
      expect(plan.blockers.join(" ")).toMatch(/correction notice or quality review/);
      expect(JSON.stringify(plan)).not.toContain("fixture-lease-secret");
    });
  });

  it("accepts only exact artifact-matched correction notice references, including an explicit archive report",()=>{
    rehearsal((current,archive,target)=>{
      current.prepare("INSERT INTO app_report_notices(scan_id,extension_id,version,artifact_sha256,state,public_note,updated_by,updated_at) VALUES('fixture-archive-scan','Fixture.Archive','1.0.0',?,'under_review','fixture-notice','fixture-current-user',?)").run(digest,ts);
      const plan=fullPlan(current,archive,target);
      expect(plan).toMatchObject({status:"READY_FOR_OPERATOR_REVIEW",report_link_counts:{notices:1,invalid_notice_links:0,valid:true},activation_authorized:false});
    });
  });

  it.each([
    "extra-slot","missing-slot","modified-timestamp","modified-schema","leased-target",
  ])("rejects a noncanonical fresh slot target (%s)",kind=>{
    rehearsal((current,archive,target)=>{
      if(kind==="extra-slot")target.exec("INSERT INTO app_scan_batch_slots(slot_id) VALUES (3)");
      if(kind==="missing-slot")target.exec("DELETE FROM app_scan_batch_slots WHERE slot_id=2");
      if(kind==="modified-timestamp")target.exec("UPDATE app_scan_batch_slots SET updated_at='2026-01-01 00:00:00' WHERE slot_id=2");
      if(kind==="modified-schema")target.exec("ALTER TABLE app_scan_batch_slots ADD COLUMN extra TEXT");
      if(kind==="leased-target"){
        user(target,"fixture-target-user","fixture-target-subject","fixture-target@example.invalid");
        leaseBatch(target,"fixture-target-user");
      }
      const plan=fullPlan(current,archive,target);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.fresh_schema_seeds.accepted).toBe(false);
      expect(plan.blockers.join(" ")).toMatch(/exact documented 0021/);
      expect(plan.fresh_nonempty_tables).toContainEqual(expect.objectContaining({table:"app_scan_batch_slots"}));
    });
  });

  it("fails closed for new non-app as well as app tables, and checks table constraint definitions",()=>{
    rehearsal((current,archive,target)=>{
      current.exec("CREATE TABLE app_future_state(id TEXT PRIMARY KEY)");
      target.exec("CREATE TABLE future_nonapp_state(id TEXT PRIMARY KEY)");
      const plan=fullPlan(current,archive,target);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.unknown_table_count).toBe(2);
      expect(plan.table_counts).toContainEqual(expect.objectContaining({table:"future_nonapp_state",classification:"operator_classification_required"}));
      expect(plan.schema_mismatches).toContainEqual(expect.objectContaining({table:"app_future_state",kind:"missing_target_table"}));
    });
  });
});

it("nonempty workspace JSON requires review even without relational notification delivery rows",()=>{
  rehearsal((current,archive,target)=>{
    current.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES('fixture-team-state','workspace','fixture-workspace','fixture-current-user',?)").run(ts);
    current.prepare("INSERT INTO app_team_state(team_id,state_json,updated_at) VALUES('fixture-team-state',?,?)").run(JSON.stringify({
      notificationChannels:[{kind:"webhook",target:"https://example.invalid/fixture-secret-webhook"}],
      scheduledDigest:{enabled:true},invitation:{token:"fixture-secret-invitation"},
    }),ts);
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.activation_authorized).toBe(false);
    expect(plan.operator_review_tables).toContainEqual(expect.objectContaining({table:"app_team_state",previous_rows:1}));
    expect(plan.table_counts).toContainEqual(expect.objectContaining({table:"app_notification_deliveries",previous_rows:0}));
    const output=JSON.stringify(plan);
    for(const secret of ["fixture-secret-webhook","fixture-secret-invitation","scheduledDigest"])expect(output).not.toContain(secret);
  });
});

it("private badge grants and orphaned usage history need explicit retention/visibility disposition",()=>{
  rehearsal((current,archive,target)=>{
    current.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES('fixture-badge-team','fixture','fixture-badges','fixture-current-user',?)").run(ts);
    current.prepare("INSERT INTO app_team_badges(id,team_id,extension_id,badge_key,display_name,version,scan_id,scan_job_id,artifact_sha256,public_token,visibility,status,created_by,created_at,updated_at) VALUES('fixture-badge','fixture-badge-team','fixture.current','fixture-badge-key','fixture','1.0.0','fixture-current-scan','fixture-current-job',?,'fixture-hidden-badge-token','private','ready','fixture-current-user',?,?)").run(digest,ts,ts);
    current.prepare("INSERT INTO app_api_key_usage(key_id,day,requests) VALUES('fixture-retired-key','2026-12-01',1)").run();
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.operator_review_tables).toContainEqual(expect.objectContaining({table:"app_team_badges",previous_rows:1}));
    expect(plan.key_usage_link_counts.previous).toEqual({valid:false,total:1,orphaned:1});
    expect(plan.blockers.join(" ")).toMatch(/unresolved key associations/);
    expect(JSON.stringify(plan)).not.toMatch(/fixture-hidden-badge-token|fixture-retired-key/);
  });
});

it("identical incomplete current and fresh snapshots still fail the independent ordinary-schema baseline",()=>{
  rehearsal((current,archive,target)=>{
    for(const conn of [current,target]){
      conn.exec("DROP TABLE app_sessions");
      conn.exec("DROP TABLE app_team_state");
    }
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.full_schema_verified).toBe(false);
    expect(plan.full_schema_mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({source:"previous",table:"app_sessions",kind:"missing_target_table"}),
      expect.objectContaining({source:"fresh",table:"app_sessions",kind:"missing_target_table"}),
      expect.objectContaining({source:"previous",table:"app_team_state",kind:"missing_target_table"}),
      expect.objectContaining({source:"fresh",table:"app_team_state",kind:"missing_target_table"}),
    ]));
  });
});

it("rejects unrecognized current job status even when no job is queued or running",()=>{
  rehearsal((current,archive,target)=>{
    current.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,created_at,updated_at) VALUES('fixture-unknown-job','fixture.unknown','1.0.0','user_request','unknown',?,?)").run(ts,ts);
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.queue_counts).toMatchObject({previous_queued:0,previous_running:0,previous_unrecognized_status:1});
    expect(plan.blockers.join(" ")).toMatch(/outside the known queued\/running\/complete\/failed/);
  });
});

function terminalBatch(conn,matchIdentity,authorized){
  report(conn,"fixture-batch-scan","fixture-batch-job","fixture.batch","user_request");
  conn.prepare("UPDATE app_scan_jobs SET requested_by='fixture-current-user',target_platform='linux-x64' WHERE id='fixture-batch-job'").run();
  if(authorized)conn.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES('fixture-batch-job','fixture-current-user',?)").run(ts);
  conn.prepare("INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,status,total_items,completed_items,created_at,updated_at) VALUES('fixture-terminal-batch','fixture-current-user','fixture-terminal-request','fixture-hash','completed',1,1,?,?)").run(ts,ts);
  conn.prepare("INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position,status,analysis_status,report_status,result_source,scan_id,attempt_count) VALUES('fixture-terminal-item','fixture-terminal-batch',?,?,'vs-marketplace',1,'completed','complete','ready','new','fixture-batch-scan',1)").run(matchIdentity?"fixture.batch":"fixture.other",matchIdentity?"1.0.0":"2.0.0");
  conn.prepare("INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,scan_id,status,created_at) VALUES('fixture-terminal-attempt','fixture-terminal-item',1,'fixture-batch-job',1,'fixture-batch-scan','completed',?)").run(ts);
  conn.prepare("UPDATE app_scan_batch_items SET current_attempt_id='fixture-terminal-attempt' WHERE id='fixture-terminal-item'").run();
}

it("blocks terminal batch identity/ACL contradictions despite intact physical foreign keys",()=>{
  rehearsal((current,archive,target)=>{
    terminalBatch(current,false,false);
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.foreign_key_violation_counts.previous).toBe(0);
    expect(plan.batch_queue_counts.previous).toMatchObject({active_items:0,active_attempts:0,occupied_slots:0});
    expect(plan.batch_identity_counts.previous).toMatchObject({valid:false,invalid_items:1,invalid_attempts:1,invalid_ready_acl:1,report_identity_review_required:1,platform_link_review_required:1});
    expect(JSON.stringify(plan)).not.toContain("fixture-terminal-item");
  });
});

it("does not infer exact registry/platform proof from otherwise consistent relational batch links",()=>{
  rehearsal((current,archive,target)=>{
    terminalBatch(current,true,true);
    const plan=fullPlan(current,archive,target);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.batch_identity_counts.previous).toMatchObject({valid:true,invalid_items:0,invalid_attempts:0,invalid_ready_acl:0,report_identity_review_required:1,platform_link_review_required:1});
    expect(plan.blockers.join(" ")).toMatch(/registry and target-platform artifact identity/);
  });
});
