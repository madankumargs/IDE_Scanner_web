import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { realpathSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

// Explicit policy; unknown tables are blockers, never guessed/copy-all.
const currentState = new Set([
  "app_users","app_profiles","app_sessions","app_teams","app_team_members","app_team_state",
  "app_team_invitations","app_email_auth_challenges","app_email_auth_codes",
  "app_ai_usage","app_notification_deliveries","app_feedback_submissions",
  "app_guest_scan_trials","app_team_badges",
]);
const special = new Map([
  ["app_scan_jobs","scan_job_metadata_preserve_ids"],
  ["app_scan_job_events","scan_event_metadata"],
  ["app_scan_reports","verify_and_replace_body_with_generation_pointer"],
  ["app_scan_report_chunks","keep_historical_body_read_only"],
  ["app_scan_report_previews","keep_historical_preview_read_only"],
  ["app_scan_job_subscribers","exact_subscriber_acl_preserve_provider_subject"],
  ["app_guest_scan_access","exact_guest_acl_preserve_token_hash"],
  ["app_scan_publication_releases","preserve_current_publication_manifest_no_legacy_promotion"],
  ["app_scan_publication_release_reports","preserve_current_publication_members"],
  ["app_scan_runner_status","regenerate_telemetry_do_not_replay"],
]);
const required = ["app_users","app_scan_jobs","app_scan_reports","app_scan_job_subscribers","app_guest_scan_access","app_scan_publication_releases","app_scan_publication_release_reports"];
const name = value => {
  if (typeof value !== "string" || !/^app_[a-z0-9_]+$/.test(value)) throw new Error("Invalid metadata table name.");
  return `"${value}"`;
};
const sha = value => createHash("sha256").update(value).digest("hex");

function tableInventory(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'app_*' ORDER BY name").all();
  const result = new Map();
  for (const { name: table } of tables) {
    const quoted=name(table);
    const columns=db.prepare(`PRAGMA table_info(${quoted})`).all().map(c=>({name:c.name,type:String(c.type||"").toUpperCase(),notnull:Number(c.notnull),pk:Number(c.pk),default:c.dflt_value}));
    const foreignKeys=db.prepare(`PRAGMA foreign_key_list(${quoted})`).all().map(f=>[f.table,f.from,f.to,f.on_update,f.on_delete,f.match].join("|")).sort();
    const uniqueIndexes=db.prepare(`PRAGMA index_list(${quoted})`).all().filter(i=>Number(i.unique)===1).map(i=>{
      // SQLite's autoindex identifiers are implementation names; compare the
      // constrained columns and partial-index predicate, not those names.
      const quotedIndex='"'+String(i.name).replaceAll('"','""')+'"';
      const cols=db.prepare(`PRAGMA index_info(${quotedIndex})`).all().map(c=>c.name);
      const definition=Number(i.partial)===1 ? db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(i.name)?.sql || "" : "";
      return JSON.stringify({cols,partial:Number(i.partial),predicate:definition.split(/\bWHERE\b/i).slice(1).join("WHERE").replace(/\s+/g," ").trim()});
    }).sort();
    const rows=Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoted}`).get().count);
    result.set(table,{columns,foreignKeys,uniqueIndexes,rows});
  }
  return result;
}
const classification = table => special.get(table) || (currentState.has(table) ? "preserve_current_account_or_control_state" : "operator_classification_required");
const schemaFingerprint = tables => sha(JSON.stringify([...tables].map(([name,{columns,foreignKeys,uniqueIndexes}])=>({name,columns,foreignKeys,uniqueIndexes}))));
const countFor=(db,table,condition="")=>Number(db.prepare(`SELECT COUNT(*) AS count FROM ${name(table)} ${condition}`).get().count);
const hasColumns=(inventory,table,cols)=>cols.every(c=>inventory.get(table)?.columns.some(x=>x.name===c));

function schemaMismatch(source,target) {
  const mismatches=[];
  for(const [table,original] of source){
    const fresh=target.get(table);
    if(!fresh){mismatches.push({table,kind:"missing_target_table"});continue}
    const byName=new Map(fresh.columns.map(c=>[c.name,c]));
    let missing=0,changed=0,mandatoryNew=0;
    for(const column of original.columns){
      const newer=byName.get(column.name);
      if(!newer){missing++;continue}
      if(newer.type!==column.type || newer.pk!==column.pk || newer.notnull!==column.notnull || newer.default!==column.default)changed++;
    }
    const oldNames=new Set(original.columns.map(c=>c.name));
    for(const column of fresh.columns)if(!oldNames.has(column.name) && column.notnull && column.default==null && !column.pk)mandatoryNew++;
    const missingFK=original.foreignKeys.filter(f=>!fresh.foreignKeys.includes(f)).length;
    const missingUnique=original.uniqueIndexes.filter(i=>!fresh.uniqueIndexes.includes(i)).length;
    const newFK=fresh.foreignKeys.filter(f=>!original.foreignKeys.includes(f)).length;
    const newUnique=fresh.uniqueIndexes.filter(i=>!original.uniqueIndexes.includes(i)).length;
    if(missing||changed||mandatoryNew||missingFK||missingUnique||newFK||newUnique)mismatches.push({table,kind:"table_contract",missing_columns:missing,changed_column_contracts:changed,new_required_columns:mandatoryNew,missing_foreign_keys:missingFK,missing_unique_indexes:missingUnique,new_foreign_keys:newFK,new_unique_indexes:newUnique});
  }
  return mismatches;
}
function overlaps(previous,legacy,table,identityColumns){
  const columns=identityColumns.join(",");
  const current=new Map();
  for(const row of previous.prepare(`SELECT ${columns} FROM ${name(table)}`).iterate())current.set(row[identityColumns[0]],JSON.stringify(identityColumns.slice(1).map(c=>row[c])));
  let total=0,conflicting=0;
  for(const row of legacy.prepare(`SELECT ${columns} FROM ${name(table)}`).iterate()){
    const key=row[identityColumns[0]];
    if(!current.has(key))continue;
    total++;
    if(current.get(key)!==JSON.stringify(identityColumns.slice(1).map(c=>row[c])))conflicting++;
  }
  return {total,conflicting_identity:conflicting};
}
function subscriberMapping(previous,legacy){
  const principalKeys=new Map();
  for(const row of previous.prepare("SELECT provider,provider_subject FROM app_users").iterate()){
    if(!row.provider||!row.provider_subject)continue;
    const key=JSON.stringify([row.provider,row.provider_subject]);
    principalKeys.set(key,(principalKeys.get(key)||0)+1);
  }
  let legacy_acl_rows=0,unresolved_legacy_subscribers=0,ambiguous_legacy_subscribers=0;
  for(const row of legacy.prepare("SELECT u.provider,u.provider_subject FROM app_scan_job_subscribers a JOIN app_scan_jobs j ON j.id=a.job_id LEFT JOIN app_users u ON u.id=a.user_id WHERE EXISTS(SELECT 1 FROM app_scan_reports r WHERE r.job_id=j.id)").iterate()){
    legacy_acl_rows++;
    const matches=row.provider&&row.provider_subject?principalKeys.get(JSON.stringify([row.provider,row.provider_subject]))||0:0;
    if(!matches)unresolved_legacy_subscribers++;
    if(matches>1)ambiguous_legacy_subscribers++;
  }
  return {legacy_acl_rows,unresolved_legacy_subscribers,ambiguous_legacy_subscribers};
}
function guestCounts(db){
  const row=db.prepare("SELECT COUNT(*) AS total, sum(CASE WHEN j.id IS NULL OR length(coalesce(a.token_hash,''))<>64 OR a.token_hash GLOB '*[^0-9a-f]*' THEN 1 ELSE 0 END) AS invalid FROM app_guest_scan_access a LEFT JOIN app_scan_jobs j ON j.id=a.job_id").get();
  return {total:Number(row.total),invalid:Number(row.invalid||0)};
}
function rollbackFingerprint(db,inventory){
  if(!hasColumns(inventory,"app_scan_publication_releases",["id","active","expected_reports","report_count_at_activation","scanner_build","policy_version","ruleset_version","score_schema_version","accuracy_gate_corpus_id","accuracy_gate_corpus_version","accuracy_gate_sha256"])||!hasColumns(inventory,"app_scan_publication_release_reports",["release_id","scan_id","extension_id","version","artifact_sha256"]))return {valid:false,active_releases:0,expected_members:0,actual_members:0};
  const releases=db.prepare("SELECT id,expected_reports,report_count_at_activation,scanner_build,policy_version,ruleset_version,score_schema_version,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256 FROM app_scan_publication_releases WHERE active=1").all();
  if(releases.length!==1)return {valid:false,active_releases:releases.length,expected_members:0,actual_members:0};
  const r=releases[0], hash=createHash("sha256");
  let members=0,invalid=0;
  for(const row of db.prepare("SELECT m.scan_id,m.extension_id,m.version,m.artifact_sha256,r.scan_id AS report_id,r.extension_id AS report_extension_id,r.version AS report_version,r.artifact_sha256 AS report_digest FROM app_scan_publication_release_reports m LEFT JOIN app_scan_reports r ON r.scan_id=m.scan_id WHERE m.release_id=? ORDER BY m.scan_id").iterate(r.id)){
    members++;
    if(!row.report_id||String(row.extension_id||"").toLowerCase()!==String(row.report_extension_id||"").toLowerCase()||row.version!==row.report_version||row.artifact_sha256!==row.report_digest||!/^[a-f0-9]{64}$/.test(row.artifact_sha256||""))invalid++;
    hash.update(JSON.stringify([row.scan_id,row.extension_id,row.version,row.artifact_sha256])+"\n");
  }
  const valid=Number(r.expected_reports)>0&&members===Number(r.expected_reports)&&Number(r.report_count_at_activation)===members&&invalid===0&&Boolean(r.accuracy_gate_corpus_id&&r.accuracy_gate_corpus_version)&&/^[a-f0-9]{64}$/.test(r.accuracy_gate_sha256||"");
  return {valid,active_releases:1,expected_members:Number(r.expected_reports),actual_members:members,invalid_members:invalid,
    active_release_identity_sha256:sha(JSON.stringify(r)),manifest_sha256:hash.digest("hex")};
}

export function planFreshScanGeneration(previous,legacy,fresh){
  const readOnlyChecks={previous:Number(previous.prepare("PRAGMA query_only").get().query_only)===1,legacy:Number(legacy.prepare("PRAGMA query_only").get().query_only)===1,fresh:Number(fresh.prepare("PRAGMA query_only").get().query_only)===1};
  if(!Object.values(readOnlyChecks).every(Boolean))throw new Error("Preflight requires query-only snapshot connections.");
  const prev=tableInventory(previous),old=tableInventory(legacy),target=tableInventory(fresh);
  const allNames=new Set([...prev.keys(),...old.keys(),...target.keys()]);
  const inventory=[...allNames].sort().map(table=>({table,classification:classification(table),previous_rows:prev.get(table)?.rows??null,legacy_rows:old.get(table)?.rows??null,fresh_rows:target.get(table)?.rows??null}));
  const unknown=inventory.filter(row=>row.classification==="operator_classification_required");
  const mismatches=schemaMismatch(prev,target);
  const missing={previous:required.filter(t=>!prev.has(t)),legacy:required.filter(t=>!old.has(t)),fresh:required.filter(t=>!target.has(t))};
  const readyTables=Object.values(missing).every(list=>list.length===0);
  const neededColumns={
    app_users:["id","provider","provider_subject"],app_scan_jobs:["id","extension_id","version","scan_purpose","status"],
    app_scan_reports:["scan_id","job_id","extension_id","version","artifact_sha256"],app_scan_job_subscribers:["job_id","user_id"],app_guest_scan_access:["job_id","token_hash"],
  };
  const missingContracts=[];
  for(const [source,tables] of [["previous",prev],["legacy",old],["fresh",target]])for(const [table,cols] of Object.entries(neededColumns))if(!hasColumns(tables,table,cols))missingContracts.push({source,table});
  const fkCount=db=>{try{return db.prepare("PRAGMA foreign_key_check").all().length}catch{return null}};
  const fkViolations={previous:fkCount(previous),legacy:fkCount(legacy),fresh:fkCount(fresh)};
  const contractsReady=readyTables&&missingContracts.length===0;
  const scans=contractsReady?overlaps(previous,legacy,"app_scan_reports",["scan_id","extension_id","version","artifact_sha256"]):null;
  const jobs=contractsReady?overlaps(previous,legacy,"app_scan_jobs",["id","extension_id","version","scan_purpose"]):null;
  const subscribers=contractsReady?subscriberMapping(previous,legacy):null;
  const guest=contractsReady?{previous:guestCounts(previous),legacy:guestCounts(legacy)}:null;
  const queue=contractsReady?{previous_running:countFor(previous,"app_scan_jobs","WHERE status='running'"),previous_queued:countFor(previous,"app_scan_jobs","WHERE status='queued'"),legacy_running:countFor(legacy,"app_scan_jobs","WHERE status='running'"),legacy_queued:countFor(legacy,"app_scan_jobs","WHERE status='queued'")}:null;
  const rollback=contractsReady?rollbackFingerprint(previous,prev):{valid:false,active_releases:0,expected_members:0,actual_members:0};
  const nonempty=inventory.filter(row=>Number(row.fresh_rows)>0).map(row=>({table:row.table,rows:row.fresh_rows}));
  const blockers=[];
  if(unknown.length)blockers.push("Unknown metadata table classifications require operator review.");
  if(mismatches.length||!contractsReady)blockers.push("Missing or mismatched source/fresh schema contracts.");
  if(Object.values(fkViolations).some(n=>n===null||n>0))blockers.push("Foreign key parity violations or unavailable checks require resolution.");
  if(scans?.total||jobs?.total)blockers.push("Overlapping report/job IDs require explicit collision reconciliation; matching metadata alone is not proof of equal report or ACL.");
  if(subscribers?.unresolved_legacy_subscribers||subscribers?.ambiguous_legacy_subscribers)blockers.push("Unresolved historical subscriber identities require explicit review, never email matching.");
  if(guest?.previous.invalid||guest?.legacy.invalid)blockers.push("Invalid historical guest ACL metadata.");
  if(queue?.previous_running)blockers.push("Current running jobs must settle before a writer binding switch.");
  if(nonempty.length)blockers.push("Fresh target is not empty; refuse automatic overwrite or duplicate copy.");
  if(!rollback.valid)blockers.push("Current active release and exact members are not a verified rollback pointer.");
  return {
    status:blockers.length?"BLOCKED":"READY_FOR_OPERATOR_REVIEW",activation_authorized:false,read_only_snapshot_checks:readOnlyChecks,
    table_counts:inventory,unknown_table_count:unknown.length,schema_mismatches:mismatches,missing_required_tables:missing,missing_identity_contracts:missingContracts,
    foreign_key_violation_counts:fkViolations,collision_counts:{reports:scans,jobs},subscriber_mapping_counts:subscribers,guest_acl_counts:guest,
    queue_counts:queue,fresh_nonempty_tables:nonempty,rollback_pointer_fingerprints:{...rollback,previous_schema_sha256:schemaFingerprint(prev),legacy_schema_sha256:schemaFingerprint(old),fresh_schema_sha256:schemaFingerprint(target)},
    blockers,
    note:"Counts and integrity fingerprints only. This preflight does not copy data or authorize cutover; report digest, source preview, subscriber/guest/team ACL and rollback parity still require separate staged rehearsal.",
  };
}

function openReadOnly(path){
  const resolved=realpathSync(path);
  if(!statSync(resolved).isFile())throw new Error("Explicit existing local SQLite snapshot file required.");
  const db=new DatabaseSync(resolved,{readOnly:true});
  db.exec("PRAGMA query_only=ON");
  return {db,resolved};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2),value=flag=>{const i=args.indexOf(flag);return i>=0?args[i+1]:""};
  const paths=["--previous","--legacy","--fresh"].map(value);
  if(paths.some(p=>!p))throw new Error("--previous, --legacy and --fresh local SQLite snapshot paths are required.");
  const opened=[];
  try{
    for(const path of paths)opened.push(openReadOnly(path));
    if(new Set(opened.map(x=>x.resolved)).size!==3)throw new Error("Use three distinct snapshot files.");
    const plan=planFreshScanGeneration(...opened.map(x=>x.db));
    console.log(JSON.stringify(plan,null,2));
    if(plan.status==="BLOCKED")process.exitCode=2;
  }finally{for(const {db} of opened)db.close()}
}
