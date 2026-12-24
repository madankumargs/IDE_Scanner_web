import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createScanArchivePointer, verifyArchivedScanBody } from "./scan-archive-pointer-v1.mjs";
import { planFreshScanGeneration } from "./plan-fresh-scan-generation.mjs";

// Deliberately no remote clients, environment variables, credentials, or
// mutation of an existing DB. SQL output is for explicitly approved, empty,
// isolated test database only; never run against a bound application DB.
const migrationFiles = [
  "d1/migrations/0001_public_registry.sql",
  "d1/migrations/0002_chunk_public_registry.sql",
  "d1/migrations/0003_atomic_public_registry.sql",
  "d1/migrations/0003_private_guardrails.sql",
  "d1/migrations/0004_private_invitations.sql",
  "d1/migrations/0005_guest_deep_scan_trials.sql",
  "d1/migrations/0006_ai_generation_usage.sql",
  "d1/migrations/0007_email_auth.sql",
  "d1/migrations/0008_team_badges.sql",
  "d1/migrations/0009_team_badge_operational_fields.sql",
  "d1/migrations/0010_notification_delivery_keys.sql",
  "d1/migrations/0011_scan_runner_status.sql",
  "d1/migrations/0012_scan_publication_releases.sql",
  "d1/migrations/0013_feedback_submissions.sql",
  "d1/migrations/0013_publication_accuracy_gate.sql",
  "d1/migrations/0014_scan_report_previews.sql",
  "d1/migrations/0015_scan_report_chunks.sql",
  "d1/migrations/0016_agent_report_storage.sql",
  "d1/migrations/0016_mcp_oauth.sql",
  "d1/migrations/0016_scan_job_claim_indexes.sql",
  "d1/migrations/0017_mcp_oauth_refresh_tokens.sql",
  "d1/migrations/0018_workspace_api_keys.sql",
  "d1/migrations/0019_admin_analytics.sql",
  "d1/migrations/0020_admin_operations.sql",
  "d1/migrations/0021_multi_scan_batches.sql",
  "d1/migrations/0022_release_lookup.sql"
];
const extra = "d1/fresh-scan-generation/001-metadata-indexes.sql";
const core = ["0003_private_guardrails.sql","0005_guest_deep_scan_trials.sql","0011_scan_runner_status.sql","0012_scan_publication_releases.sql","0013_publication_accuracy_gate.sql","0014_scan_report_previews.sql","0015_scan_report_chunks.sql"].map(p=>"d1/migrations/"+p);
const q = value => value === null ? "NULL" : typeof value === "number" ? String(value) : "'"+String(value).replaceAll("'","''")+"'";
const row = (table,columns,values) => `INSERT INTO ${table}(${columns.join(",")}) VALUES(${values.map(q).join(",")});`;
const ts="2026-12-24T00:00:00.000Z";
const alpha="f".repeat(40), attestation="a".repeat(64);
const hash = text => createHash("sha256").update(text).digest("hex");
const prefix="d1-rehearsal-20261224-";
const owner=prefix+"owner", stranger=prefix+"stranger", guestHash=hash("synthetic-guest-not-a-live-cookie"), trialHash=hash("synthetic-trial");
const account = [
  row("app_users",["id","email","provider_subject","created_at","updated_at"],[owner,"d1-rehearsal-owner@example.invalid",prefix+"subject-owner",ts,ts]),
  row("app_users",["id","email","provider_subject","created_at","updated_at"],[stranger,"d1-rehearsal-stranger@example.invalid",prefix+"subject-stranger",ts,ts]),
  row("app_profiles",["user_id","updated_at"],[owner,ts]),
  row("app_profiles",["user_id","updated_at"],[stranger,ts]),
  row("app_teams",["id","name","slug","created_by","created_at"],[prefix+"team","Synthetic D1 rehearsal",prefix+"team",owner,ts]),
  row("app_team_members",["team_id","user_id","role","created_at"],[prefix+"team",owner,"owner",ts]),
  row("app_team_state",["team_id","state_json","updated_at"],[prefix+"team","{}",ts]),
];
const variants=[
  ["public-inline","public_intelligence",null],
  ["public-previous","public_intelligence","previous"],
  ["private-previous","user_request","previous"],
  ["private-legacy","user_request","legacy"],
  ["guest-legacy","guest_trial","legacy"],
  ["unpublished","public_intelligence",null],
];
function report(variant){
  const [key,purpose,generation]=variant;
  const scan_id=prefix+"scan-"+key, job_id=prefix+"job-"+key, extension_id="d1.rehearsal-"+key, version="1.0.0";
  const artifact_sha256=hash("synthetic-artifact:"+key), exact={scan_id,extension_id,version,artifact_sha256};
  const preview="/* synthetic fixture only */";
  const json=JSON.stringify({metadata:{profile:"deep"},extensions:[{extension_id,version,artifact_identity:{extension_id,version,sha256:artifact_sha256},analysis_status:"complete",decision:"allow",analysis_coverage:{status:"complete",required_providers_complete:true,coverage_percent:100},artifact_inventory:{files:[{path:"fixture.js",sha256:hash(preview),size_bytes:preview.length}]}}]});
  const pointer=generation ? createScanArchivePointer(generation,exact,json) : null;
  return {key,purpose,generation,job_id,exact,preview,json,pointer};
}
const reports=variants.map(report);
function reportRows(r,stored,includePreview,ownerId=owner){
  const {key,purpose,job_id,exact,preview}=r;
  const {scan_id,extension_id,version,artifact_sha256}=exact;
  const rows=[
    row("app_scan_jobs",["id","extension_id","version","status","lifecycle_stage","scan_purpose","requested_by","expected_scanner_build","target_platform","created_at","updated_at"],[job_id,extension_id,version,"complete","completed",purpose,purpose==="user_request"?ownerId:null,alpha,"universal",ts,ts]),
    row("app_scan_reports",["scan_id","job_id","extension_id","version","artifact_sha256","report_json","created_at"],[scan_id,job_id,extension_id,version,artifact_sha256,stored,ts]),
    row("app_scan_job_events",["job_id","stage","event_type","detail_json","created_at"],[job_id,"completed","fixture_only","{}",ts]),
  ];
  if(purpose==="user_request") rows.push(row("app_scan_job_subscribers",["job_id","user_id","created_at"],[job_id,ownerId,ts]));
  if(purpose==="guest_trial") rows.push(row("app_guest_scan_access",["job_id","token_hash","trial_key","created_at"],[job_id,guestHash,trialHash,ts]));
  if(includePreview) rows.push(row("app_scan_report_previews",["scan_id","path","content","content_sha256","created_at"],[scan_id,"fixture.js",preview,hash(preview),ts]));
  return rows;
}
function releaseRows(rs){
  const id=prefix+"release";
  return [
    row("app_scan_publication_releases",["id","policy_version","ruleset_version","score_schema_version","scanner_build","expected_reports","report_count_at_activation","active","created_at","activated_at","accuracy_gate_corpus_id","accuracy_gate_corpus_version","accuracy_gate_sha256"],[id,"fixture","fixture","fixture",alpha,rs.length,rs.length,1,ts,ts,"synthetic-only","1",attestation]),
    ...rs.map(r=>row("app_scan_publication_release_reports",["release_id","scan_id","extension_id","version","artifact_sha256"],[id,r.exact.scan_id,r.exact.extension_id,r.exact.version,r.exact.artifact_sha256])),
  ];
}
const seed = [...account,
  row("app_guest_scan_trials",["trial_key","scan_count","window_started_at","last_scan_at","created_at"],[trialHash,1,ts,ts,ts]),
  ...reports.flatMap(r=>reportRows(r,r.pointer?JSON.stringify(r.pointer):r.json,!r.pointer)),
  ...releaseRows(reports.filter(r=>r.key.startsWith("public-"))),
].join("\n");

// All output columns are counts only. The literals refer only to known
// synthetic fixture keys. No query accesses any production or archive DB.
const metrics={
  application_tables:"SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'app_*'",
  registry_tables:"SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'registry_*'",
  batch_slots:"SELECT COUNT(*) FROM app_scan_batch_slots",
  users:"SELECT COUNT(*) FROM app_users",
  profiles:"SELECT COUNT(*) FROM app_profiles",
  teams:"SELECT COUNT(*) FROM app_teams",
  members:"SELECT COUNT(*) FROM app_team_members",
  team_state:"SELECT COUNT(*) FROM app_team_state",
  jobs:"SELECT COUNT(*) FROM app_scan_jobs",
  complete_jobs:"SELECT COUNT(*) FROM app_scan_jobs WHERE status='complete'",
  dispatchable_jobs:"SELECT COUNT(*) FROM app_scan_jobs WHERE status IN ('queued','running')",
  reports:"SELECT COUNT(*) FROM app_scan_reports",
  inline_reports:"SELECT COUNT(*) FROM app_scan_reports WHERE json_valid(report_json)=1 AND json_extract(report_json,'$.format') IS NULL",
  previous_pointers:"SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='previous'",
  legacy_pointers:"SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='legacy'",
  malformed_pointer_identity:"SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND (coalesce(json_extract(report_json,'$.scan_id'),'')<>scan_id OR coalesce(json_extract(report_json,'$.extension_id'),'')<>extension_id OR coalesce(json_extract(report_json,'$.version'),'')<>version OR coalesce(json_extract(report_json,'$.artifact_sha256'),'')<>artifact_sha256 OR length(coalesce(json_extract(report_json,'$.report_sha256'),''))<>64 OR coalesce(json_extract(report_json,'$.report_sha256'),'') GLOB '*[^0-9a-f]*')",
  chunks:"SELECT COUNT(*) FROM app_scan_report_chunks",
  previews:"SELECT COUNT(*) FROM app_scan_report_previews",
  events:"SELECT COUNT(*) FROM app_scan_job_events",
  subscribers:"SELECT COUNT(*) FROM app_scan_job_subscribers",
  guest_acl:"SELECT COUNT(*) FROM app_guest_scan_access",
  guest_trials:"SELECT COUNT(*) FROM app_guest_scan_trials",
  active_releases:"SELECT COUNT(*) FROM app_scan_publication_releases WHERE active=1",
  exact_public_members:"SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_publication_releases l ON l.id=m.release_id JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE l.active=1 AND l.activated_at IS NOT NULL AND l.accuracy_gate_sha256='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' AND lower(m.extension_id)=lower(r.extension_id) AND m.version=r.version AND m.artifact_sha256=r.artifact_sha256 AND j.scan_purpose='public_intelligence'",
  public_private_or_guest:"SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE j.scan_purpose<>'public_intelligence'",
  subscriber_entitled:"SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id="+q(owner)+" AND j.scan_purpose IN ('user_request','guest_trial','team_badge')",
  subscriber_denied:"SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id="+q(stranger)+" AND j.scan_purpose IN ('user_request','guest_trial','team_badge')",
  guest_entitled:"SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash="+q(guestHash)+" AND j.scan_purpose='guest_trial'",
  guest_wrong_token:"SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash="+q(hash("wrong-fixture-token"))+" AND j.scan_purpose='guest_trial'",
};
// D1 limits compound SELECT terms more tightly than desktop SQLite.
// Each bounded SELECT returns a single count-only row with at most seven
// named columns. Run the statements individually or in read-only sequence.
const metricEntries=Object.entries(metrics);
const verifyQueries=[];
for(let start=0;start<metricEntries.length;start+=7){
  verifyQueries.push("SELECT "+metricEntries.slice(start,start+7).map(([name,sql])=>`(${sql}) AS ${name}`).join(",\n  ")+";");
}
const verifySQL=verifyQueries.join("\n\n");
const expected={application_tables:49,registry_tables:7,batch_slots:2,users:2,profiles:2,teams:1,members:1,team_state:1,jobs:6,complete_jobs:6,dispatchable_jobs:0,reports:6,inline_reports:2,previous_pointers:2,legacy_pointers:2,malformed_pointer_identity:0,chunks:0,previews:2,events:6,subscribers:2,guest_acl:1,guest_trials:1,active_releases:1,exact_public_members:2,public_private_or_guest:0,subscriber_entitled:2,subscriber_denied:0,guest_entitled:1,guest_wrong_token:0};
function schema(files){return [...files,extra].map(path=>readFileSync(new URL("../"+path,import.meta.url),"utf8")).join("\n\n");}
function init(files){
  const db=new DatabaseSync(":memory:");db.exec("PRAGMA foreign_keys=ON");db.exec(schema(files));return db;
}
function check(){
  const generated={schema:schema(migrationFiles)+"\n",seed:seed+"\n",verify:verifySQL+"\n"};
  for(const [key,sql] of Object.entries(generated)){
    const snapshot=readFileSync(new URL("../d1/fresh-scan-generation/staging-rehearsal/"+key+".sql",import.meta.url),"utf8");
    if(snapshot!==sql)throw new Error("Staging rehearsal SQL snapshot drift: "+key);
  }
  const fresh=init(migrationFiles), previous=init(core), legacy=init(core), empty=init(core);
  try{
    fresh.exec(seed);
    const result=Object.assign({},...verifyQueries.map(sql=>fresh.prepare(sql).get()));
    const fk=fresh.prepare("PRAGMA foreign_key_check").all().length;
    const exact=Object.keys(expected).every(k=>expected[k]===result[k])&&fk===0;
    // Actual distinct read-only local archive bodies and current ACL metadata;
    // never create or query a second remote database.
    // The full fixture above still verifies workspace JSON exists. The core
    // planner readiness example deliberately omits operator-sensitive state.
    const coreAccount=account.filter(statement=>!statement.startsWith("INSERT INTO app_team_state("));
    previous.exec(coreAccount.join("\n"));legacy.exec(coreAccount.join("\n"));
    for(const r of reports.filter(r=>r.generation)) {
      const source=r.generation==="previous"?previous:legacy;
      source.exec(reportRows(r,r.json,true).join("\n"));
    }
    previous.exec(releaseRows(reports.filter(r=>r.key==="public-previous")).join("\n"));
    const pointerResults={verified:0,mismatched_generation_denied:0,corrupt_digest_denied:0};
    previous.exec("PRAGMA query_only=ON");legacy.exec("PRAGMA query_only=ON");empty.exec("PRAGMA query_only=ON");
    for(const r of reports.filter(r=>r.generation)){
      const current=fresh.prepare("SELECT * FROM app_scan_reports WHERE scan_id=?").get(r.exact.scan_id);
      const source=r.generation==="previous"?previous:legacy;const wrong=r.generation==="previous"?legacy:previous;
      const body=source.prepare("SELECT report_json FROM app_scan_reports WHERE scan_id=?").get(r.exact.scan_id)?.report_json;
      const missing=wrong.prepare("SELECT report_json FROM app_scan_reports WHERE scan_id=?").get(r.exact.scan_id)?.report_json;
      if(verifyArchivedScanBody(current.report_json,current,body))pointerResults.verified++;
      if(!verifyArchivedScanBody(current.report_json,current,missing))pointerResults.mismatched_generation_denied++;
      if(!verifyArchivedScanBody(current.report_json,current,body+" "))pointerResults.corrupt_digest_denied++;
    }
    const plan=planFreshScanGeneration(previous,legacy,empty,{schemaMode:"core_fixture"});
    const summary={sql_snapshot_bytes_match:true,fixture_expected_match:exact,foreign_key_violations:fk,metrics:result,pointer_checks:pointerResults,core_preflight:{status:plan.status,schema_scope:plan.schema_scope,full_schema_verified:plan.full_schema_verified,activation_authorized:plan.activation_authorized,unknown_tables:plan.unknown_table_count,blocker_count:plan.blockers.length},sqlite_bytes:fresh.prepare("PRAGMA page_count").get().page_count*fresh.prepare("PRAGMA page_size").get().page_size};
    console.log(JSON.stringify(summary,null,2));
    if(!exact||Object.values(pointerResults).some(n=>n!==4)||plan.status!=="CORE_FIXTURE_ONLY"||plan.full_schema_verified||plan.activation_authorized)process.exitCode=1;
  } finally {for(const db of [fresh,previous,legacy,empty])db.close();}
}
const mode=process.argv[2];
if(mode==="schema")process.stdout.write(schema(migrationFiles)+"\n");
else if(mode==="seed")process.stdout.write(seed+"\n");
else if(mode==="verify")process.stdout.write(verifySQL+"\n");
else if(mode==="check")check();
else throw new Error("Use schema, seed, verify or check. This script never runs remote SQL.");
