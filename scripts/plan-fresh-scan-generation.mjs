import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { realpathSync, statSync, readdirSync, readFileSync } from "node:fs";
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
  // Current authority/control state is not reclaimed historical state.
  ["app_team_state","preserve_current_workspace_state_operator_review_no_delivery_replay"],
  ["app_team_badges","preserve_current_badge_tokens_visibility_revocation_operator_review"],
  ["app_admin_members","preserve_current_admin_acl_operator_review"],
  ["app_admin_audit","preserve_current_append_only_admin_audit_operator_review"],
  ["app_admin_incidents","preserve_current_incident_dedup_no_notification_replay"],
  ["app_admin_sso_tickets","expire_or_invalidate_one_time_sso_tickets_operator_review"],
  ["app_oauth_clients","preserve_current_oauth_client_registry_operator_review"],
  ["app_oauth_authorization_codes","expire_or_invalidate_one_time_oauth_codes_operator_review"],
  ["app_oauth_access_tokens","preserve_or_invalidate_current_access_credentials_operator_review"],
  ["app_oauth_refresh_tokens","preserve_or_invalidate_current_refresh_credentials_operator_review"],
  ["app_workspace_api_keys","preserve_or_invalidate_current_scoped_key_credentials_operator_review"],
  ["app_api_key_usage","preserve_current_api_usage_accounting_not_credentials"],
  ["app_agent_reports","retain_agent_evidence_archive_operator_routing_required"],
  ["app_agent_report_chunks","retain_agent_evidence_chunks_archive_operator_routing_required"],
  ["app_analytics_events","retain_current_private_analytics_under_operator_retention_policy"],
  ["app_analytics_limits","preserve_or_settle_current_rate_limit_windows_operator_review"],
  ["app_blog_posts","preserve_current_blog_publication_and_drafts_operator_review"],
  ["app_llm_pricing","preserve_current_pricing_configuration_no_billing_change"],
  ["app_llm_usage","preserve_current_usage_ledger_no_historical_replay"],
  ["app_product_facts","preserve_current_fact_revisions_and_approvals_operator_review"],
  ["app_quality_cases","preserve_current_exact_report_quality_cases_operator_review"],
  ["app_quality_reviews","preserve_current_append_only_quality_reviews_operator_review"],
  ["app_report_notices","preserve_current_exact_artifact_correction_notices"],
  ["app_scan_batches","preserve_current_user_batches_idempotency_no_historical_dispatch"],
  ["app_scan_batch_items","preserve_current_item_identity_attempt_and_report_links"],
  ["app_scan_batch_attempts","preserve_current_attempt_identity_after_reconciliation_no_replay"],
  ["app_scan_batch_usage","preserve_current_utc_batch_quota_and_bonus_counters"],
  ["app_scan_batch_slots","initialize_exact_idle_schema_slots_current_leases_must_settle"],
  ["app_social_posts","preserve_current_publication_workflow_operator_no_replay"],
  ["app_sessions","preserve_or_invalidate_current_session_credentials_operator_review"],
  ["app_team_invitations","preserve_or_invalidate_current_invitation_credentials_operator_review"],
  ["app_email_auth_challenges","expire_or_invalidate_current_email_auth_operator_review"],
  ["app_email_auth_codes","expire_or_invalidate_current_email_codes_operator_review"],
  ["app_notification_deliveries","preserve_current_delivery_identity_no_external_replay_operator_review"],
  ["app_feedback_submissions","retain_private_feedback_archive_operator_review"],
  ["feedback_submissions","retain_private_feedback_archive_operator_review"],
  // Existing public catalog generations never become fresh private metadata.
  ...["registry_sections","registry_section_chunks","registry_product_chunks",
    "registry_publications","registry_publication_state","registry_section_chunks_v2","registry_product_chunks_v2"]
    .map(table=>[table,"retain_public_registry_archive_separate_binding"]),
]);

// A recognized table is not approved for migration. These scopes require a
// specific operator decision when records are present. Historical credentials
// remain in read-only archives; the new generation must never activate them.
const currentOperatorReview = new Set([
  "app_team_state","app_team_badges","app_sessions","app_team_invitations","app_email_auth_challenges","app_email_auth_codes",
  "app_admin_members","app_admin_audit","app_admin_incidents","app_admin_sso_tickets",
  "app_oauth_clients","app_oauth_authorization_codes","app_oauth_access_tokens","app_oauth_refresh_tokens",
  "app_workspace_api_keys","app_analytics_events","app_analytics_limits","app_blog_posts",
  "app_product_facts","app_quality_cases","app_quality_reviews","app_social_posts",
  "app_notification_deliveries","app_feedback_submissions","feedback_submissions",
  "registry_sections","registry_section_chunks","registry_product_chunks","registry_publications",
  "registry_publication_state","registry_section_chunks_v2","registry_product_chunks_v2",
]);
const eitherArchiveOperatorReview = new Set(["app_agent_reports","app_agent_report_chunks"]);
const required = ["app_users","app_scan_jobs","app_scan_reports","app_scan_job_subscribers","app_guest_scan_access","app_scan_publication_releases","app_scan_publication_release_reports"];
const name = value => {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error("Unsupported metadata table identifier.");
  return `"${value}"`;
};
const sha = value => createHash("sha256").update(value).digest("hex");
const normalizeDefinition = value => String(value || "").replace(/\s+/g," ").trim();

function tableInventory(db) {
  const tables = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all();
  const result = new Map();
  for (const { name: table, sql } of tables) {
    const quoted=name(table);
    const columns=db.prepare(`PRAGMA table_info(${quoted})`).all().map(c=>({name:c.name,type:String(c.type||"").toUpperCase(),notnull:Number(c.notnull),pk:Number(c.pk),default:c.dflt_value}));
    const foreignKeys=db.prepare(`PRAGMA foreign_key_list(${quoted})`).all().map(f=>[f.table,f.from,f.to,f.on_update,f.on_delete,f.match].join("|")).sort();
    const uniqueIndexes=db.prepare(`PRAGMA index_list(${quoted})`).all().filter(i=>Number(i.unique)===1).map(i=>{
      // SQLite's autoindex identifiers are implementation names; compare the
      // constrained columns and partial-index predicate, not those names.
      const quotedIndex='"'+String(i.name).replaceAll('"','""')+'"';
      const cols=db.prepare(`PRAGMA index_xinfo(${quotedIndex})`).all()
        .filter(c=>Number(c.key)===1).map(c=>({name:c.name,cid:Number(c.cid),descending:Number(c.desc),collation:c.coll}));
      const definition=db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(i.name)?.sql || "";
      // Explicit expression/collation/order constraints are not interchangeable
      // just because PRAGMA index_info lists the same column names.
      return JSON.stringify({cols,partial:Number(i.partial),definition:normalizeDefinition(definition)});
    }).sort();
    const rows=Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoted}`).get().count);
    result.set(table,{columns,foreignKeys,uniqueIndexes,rows,definition:normalizeDefinition(sql)});
  }
  return result;
}
const classification = table => special.get(table) || (currentState.has(table) ? "preserve_current_account_or_control_state" : "operator_classification_required");
const schemaFingerprint = tables => sha(JSON.stringify([...tables].map(([name,{columns,foreignKeys,uniqueIndexes,definition}])=>({name,columns,foreignKeys,uniqueIndexes,definition}))));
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
    const definitionChanged=original.definition!==fresh.definition;
    if(missing||changed||mandatoryNew||missingFK||missingUnique||newFK||newUnique||definitionChanged)mismatches.push({table,kind:"table_contract",missing_columns:missing,changed_column_contracts:changed,new_required_columns:mandatoryNew,missing_foreign_keys:missingFK,missing_unique_indexes:missingUnique,new_foreign_keys:newFK,new_unique_indexes:newUnique,table_definition_changed:definitionChanged});
  }
  return mismatches;
}
function ordinarySchemaBaseline(){
  // Trusted checked-in schema only; no source data and no target writes.
  const db=new DatabaseSync(":memory:");
  try{
    const root=new URL("../d1/migrations/",import.meta.url);
    for(const file of readdirSync(root).filter(name=>name.endsWith(".sql")).sort())db.exec(readFileSync(new URL(file,root),"utf8"));
    return tableInventory(db);
  }finally{db.close()}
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

// Exact 0021_multi_scan_batches.sql table contract. A timestamp is generated
// once for the two schema seeds; no operational lease state may be present.
const expectedSlotDefinition=normalizeDefinition(`CREATE TABLE app_scan_batch_slots (
  slot_id INTEGER PRIMARY KEY CHECK (slot_id > 0),
  attempt_id TEXT UNIQUE REFERENCES app_scan_batch_attempts(id) ON DELETE RESTRICT,
  reserved_at TEXT,
  lease_expires_at TEXT,
  lease_token TEXT UNIQUE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (attempt_id IS NULL AND reserved_at IS NULL AND lease_expires_at IS NULL AND lease_token IS NULL)
    OR (attempt_id IS NOT NULL AND reserved_at IS NOT NULL AND lease_expires_at IS NOT NULL
        AND lease_expires_at > reserved_at AND lease_token IS NOT NULL AND length(lease_token) > 0)
  )
) STRICT`);
function freshSlotSeeds(db,inventory){
  const table=inventory.get("app_scan_batch_slots");
  if(!table)return {present:false,accepted:false,rows:0};
  const schemaValid=table.definition===expectedSlotDefinition;
  if(!schemaValid)return {present:true,accepted:false,rows:table.rows,schema_valid:false};
  // Count only; never read a lease token or timestamp into output.
  const row=db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN slot_id IN (1,2) AND typeof(slot_id)='integer' AND attempt_id IS NULL
      AND reserved_at IS NULL AND lease_expires_at IS NULL AND lease_token IS NULL
      AND typeof(updated_at)='text' AND length(updated_at)=19
      AND datetime(updated_at,'+0 seconds')=updated_at THEN 1 ELSE 0 END) AS idle_seeds,
    COUNT(DISTINCT updated_at) AS timestamps FROM app_scan_batch_slots`).get();
  const accepted=Number(row.total)===2&&Number(row.idle_seeds)===2&&Number(row.timestamps)===1;
  return {present:true,accepted,rows:table.rows,schema_valid:true};
}

const batchColumns={
  app_scan_batches:["status"],
  app_scan_batch_items:["status","batch_id","current_attempt_id"],
  app_scan_batch_attempts:["status","batch_item_id","scan_job_id","scan_id"],
  app_scan_batch_usage:["user_id","usage_date","batches_used","bonus_batches"],
  app_scan_batch_slots:["slot_id","attempt_id","reserved_at","lease_expires_at","lease_token"],
};
function batchQueueCounts(db,inventory){
  if(!Object.keys(batchColumns).some(table=>inventory.has(table)))return null;
  if(!Object.entries(batchColumns).every(([table,cols])=>hasColumns(inventory,table,cols)))return {valid:false};
  return {
    valid:true,
    queued_batches:countFor(db,"app_scan_batches","WHERE status='queued'"),
    running_batches:countFor(db,"app_scan_batches","WHERE status='running'"),
    queued_items:countFor(db,"app_scan_batch_items","WHERE status='queued'"),
    active_items:countFor(db,"app_scan_batch_items","WHERE status IN ('reserved','dispatched','scanning')"),
    queued_attempts:countFor(db,"app_scan_batch_attempts","WHERE status='queued'"),
    active_attempts:countFor(db,"app_scan_batch_attempts","WHERE status IN ('reserved','dispatched','scanning')"),
    occupied_slots:countFor(db,"app_scan_batch_slots","WHERE attempt_id IS NOT NULL OR reserved_at IS NOT NULL OR lease_expires_at IS NOT NULL OR lease_token IS NOT NULL"),
    slot_count:countFor(db,"app_scan_batch_slots"),
    unexpected_slot_ids:countFor(db,"app_scan_batch_slots","WHERE slot_id NOT IN (1,2)"),
  };
}

function batchIdentityParity(db,inventory){
  if(!Object.keys(batchColumns).some(table=>inventory.has(table)))return null;
  const links={
    app_scan_batches:["id","user_id"],
    app_scan_batch_items:["id","batch_id","extension_id","version","registry","status","attempt_count","current_attempt_id","scan_id","report_status","result_source"],
    app_scan_batch_attempts:["id","batch_item_id","attempt_number","scan_job_id","scan_id","creates_job"],
    app_scan_jobs:["id","extension_id","version","target_platform","requested_by","scan_purpose"],
    app_scan_reports:["scan_id","job_id","extension_id","version","artifact_sha256"],
    app_scan_job_subscribers:["job_id","user_id"],
  };
  if(!Object.entries(links).every(([table,cols])=>hasColumns(inventory,table,cols)))return {valid:false};
  const items=db.prepare(`SELECT
    sum(CASE WHEN b.id IS NULL OR i.registry NOT IN ('vs-marketplace','openvsx')
      OR (i.current_attempt_id IS NOT NULL AND (a.id IS NULL OR a.attempt_number<>i.attempt_count))
      OR (i.status='completed' AND i.result_source IN ('new','shared') AND i.current_attempt_id IS NULL)
      OR (i.scan_id IS NOT NULL AND (r.scan_id IS NULL OR lower(r.extension_id)<>lower(i.extension_id)
        OR r.version<>i.version OR length(coalesce(r.artifact_sha256,''))<>64 OR r.artifact_sha256 GLOB '*[^0-9a-f]*'
        OR j.id IS NULL OR lower(j.extension_id)<>lower(i.extension_id) OR j.version<>i.version))
      OR (i.report_status='ready' AND i.scan_id IS NULL)
      OR (i.scan_id IS NOT NULL AND a.id IS NOT NULL AND a.scan_id IS NOT NULL AND a.scan_id<>i.scan_id)
      OR (i.report_status='ready' AND a.id IS NOT NULL AND (a.scan_id IS NULL OR a.scan_id<>i.scan_id))
      OR (i.scan_id IS NOT NULL AND a.scan_job_id IS NOT NULL AND r.job_id<>a.scan_job_id)
      THEN 1 ELSE 0 END) AS invalid_items,
    sum(CASE WHEN i.report_status='ready' AND (b.id IS NULL OR r.scan_id IS NULL OR j.id IS NULL
      OR j.scan_purpose NOT IN ('user_request','guest_trial','team_badge')
      OR NOT EXISTS(SELECT 1 FROM app_scan_job_subscribers s WHERE s.job_id=j.id AND s.user_id=b.user_id))
      THEN 1 ELSE 0 END) AS invalid_ready_acl,
    sum(CASE WHEN i.scan_id IS NOT NULL OR EXISTS(SELECT 1 FROM app_scan_batch_attempts ba WHERE ba.batch_item_id=i.id AND ba.scan_id IS NOT NULL)
      THEN 1 ELSE 0 END) AS report_identity_review_required
    FROM app_scan_batch_items i LEFT JOIN app_scan_batches b ON b.id=i.batch_id
    LEFT JOIN app_scan_batch_attempts a ON a.id=i.current_attempt_id AND a.batch_item_id=i.id
    LEFT JOIN app_scan_reports r ON r.scan_id=i.scan_id LEFT JOIN app_scan_jobs j ON j.id=r.job_id`).get();
  const attempts=db.prepare(`SELECT
    sum(CASE WHEN i.id IS NULL OR b.id IS NULL
      OR (a.scan_job_id IS NOT NULL AND (j.id IS NULL OR lower(j.extension_id)<>lower(i.extension_id) OR j.version<>i.version))
      OR (a.scan_id IS NOT NULL AND (r.scan_id IS NULL OR lower(r.extension_id)<>lower(i.extension_id)
        OR r.version<>i.version OR a.scan_job_id IS NULL OR r.job_id<>a.scan_job_id
        OR length(coalesce(r.artifact_sha256,''))<>64 OR r.artifact_sha256 GLOB '*[^0-9a-f]*'))
      OR (a.creates_job=1 AND a.scan_job_id IS NOT NULL AND
        (j.requested_by IS NULL OR j.requested_by<>b.user_id OR j.scan_purpose<>'user_request'))
      THEN 1 ELSE 0 END) AS invalid_attempts,
    sum(CASE WHEN j.target_platform IS NOT NULL AND length(trim(j.target_platform))>0 THEN 1 ELSE 0 END) AS platform_link_review_required
    FROM app_scan_batch_attempts a LEFT JOIN app_scan_batch_items i ON i.id=a.batch_item_id
    LEFT JOIN app_scan_batches b ON b.id=i.batch_id LEFT JOIN app_scan_jobs j ON j.id=a.scan_job_id
    LEFT JOIN app_scan_reports r ON r.scan_id=a.scan_id`).get();
  const invalid_items=Number(items.invalid_items||0),invalid_attempts=Number(attempts.invalid_attempts||0),invalid_ready_acl=Number(items.invalid_ready_acl||0);
  // The relational schema stores item registry and job target_platform, but
  // not the report's actual registry/platform. Never infer package identity
  // from catalog data or parse sensitive report bodies in this planner.
  return {valid:invalid_items===0&&invalid_attempts===0&&invalid_ready_acl===0,
    invalid_items,invalid_attempts,invalid_ready_acl,
    report_identity_review_required:Number(items.report_identity_review_required||0),
    platform_link_review_required:Number(attempts.platform_link_review_required||0)};
}

function reportLinkParity(previous,legacy,inventory){
  const counts={notices:0,invalid_notice_links:0,quality_cases:0,invalid_quality_case_links:0,invalid_review_pointers:0,valid:true};
  const lookup="SELECT extension_id,version,artifact_sha256 FROM app_scan_reports WHERE scan_id=?";
  const currentReport=previous.prepare(lookup), archiveReport=legacy.prepare(lookup);
  const matchedReport=(scanId,extensionId,version,digest)=>{
    const matches=[currentReport.get(scanId),archiveReport.get(scanId)].filter(Boolean);
    if(matches.length!==1)return false;
    const report=matches[0];
    return String(report.extension_id||"").toLowerCase()===String(extensionId||"").toLowerCase()
      && report.version===version && (digest===undefined || (/^[a-f0-9]{64}$/.test(digest||"")&&report.artifact_sha256===digest));
  };
  if(inventory.has("app_report_notices")){
    counts.notices=inventory.get("app_report_notices").rows;
    if(!hasColumns(inventory,"app_report_notices",["scan_id","extension_id","version","artifact_sha256"]))counts.valid=false;
    else for(const row of previous.prepare("SELECT scan_id,extension_id,version,artifact_sha256 FROM app_report_notices").iterate()){
      if(!matchedReport(row.scan_id,row.extension_id,row.version,row.artifact_sha256))counts.invalid_notice_links++;
    }
  }
  if(inventory.has("app_quality_cases")){
    counts.quality_cases=inventory.get("app_quality_cases").rows;
    if(!hasColumns(inventory,"app_quality_cases",["id","scan_id","extension_id","release_version","last_review_id"])||
      !hasColumns(inventory,"app_quality_reviews",["id","case_id"]))counts.valid=false;
    else {
      const review=previous.prepare("SELECT 1 FROM app_quality_reviews WHERE id=? AND case_id=?");
      for(const row of previous.prepare("SELECT id,scan_id,extension_id,release_version,last_review_id FROM app_quality_cases").iterate()){
        if(!matchedReport(row.scan_id,row.extension_id,row.release_version))counts.invalid_quality_case_links++;
        if(row.last_review_id!=null&&!review.get(row.last_review_id,row.id))counts.invalid_review_pointers++;
      }
    }
  }
  counts.valid=counts.valid&&counts.invalid_notice_links===0&&counts.invalid_quality_case_links===0&&counts.invalid_review_pointers===0;
  return counts;
}

// Usage is reporting/accounting, not a credential authority. An orphan may
// be legitimate retention after key deletion, but must be explicitly
// reconciled instead of manufacturing a replacement credential or hiding it.
function keyUsageParity(db,inventory){
  if(!inventory.has("app_api_key_usage"))return null;
  if(!hasColumns(inventory,"app_api_key_usage",["key_id"])||!hasColumns(inventory,"app_workspace_api_keys",["id"]))return {valid:false,total:inventory.get("app_api_key_usage").rows,orphaned:null};
  const row=db.prepare(`SELECT COUNT(*) AS total,sum(CASE WHEN k.id IS NULL THEN 1 ELSE 0 END) AS orphaned
    FROM app_api_key_usage u LEFT JOIN app_workspace_api_keys k ON k.id=u.key_id`).get();
  const orphaned=Number(row.orphaned||0);
  return {valid:orphaned===0,total:Number(row.total),orphaned};
}

export function planFreshScanGeneration(previous,legacy,fresh,{schemaMode="full"}={}){
  if(schemaMode!=="full"&&schemaMode!=="core_fixture")throw new Error("Unsupported preflight schema mode.");
  const readOnlyChecks={previous:Number(previous.prepare("PRAGMA query_only").get().query_only)===1,legacy:Number(legacy.prepare("PRAGMA query_only").get().query_only)===1,fresh:Number(fresh.prepare("PRAGMA query_only").get().query_only)===1};
  if(!Object.values(readOnlyChecks).every(Boolean))throw new Error("Preflight requires query-only snapshot connections.");
  const prev=tableInventory(previous),old=tableInventory(legacy),target=tableInventory(fresh);
  const allNames=new Set([...prev.keys(),...old.keys(),...target.keys()]);
  const inventory=[...allNames].sort().map(table=>({table,classification:classification(table),previous_rows:prev.get(table)?.rows??null,legacy_rows:old.get(table)?.rows??null,fresh_rows:target.get(table)?.rows??null}));
  const unknown=inventory.filter(row=>row.classification==="operator_classification_required");
  const mismatches=schemaMismatch(prev,target);
  const baseline=schemaMode==="full"?ordinarySchemaBaseline():null;
  const fullSchemaMismatches=baseline?[
    ...schemaMismatch(baseline,prev).map(row=>({...row,source:"previous"})),
    ...schemaMismatch(baseline,target).map(row=>({...row,source:"fresh"})),
  ]:[];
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
  const queue=contractsReady?{previous_running:countFor(previous,"app_scan_jobs","WHERE status='running'"),previous_queued:countFor(previous,"app_scan_jobs","WHERE status='queued'"),legacy_running:countFor(legacy,"app_scan_jobs","WHERE status='running'"),legacy_queued:countFor(legacy,"app_scan_jobs","WHERE status='queued'"),
    previous_unrecognized_status:countFor(previous,"app_scan_jobs","WHERE status IS NULL OR status NOT IN ('queued','running','complete','failed')"),
    legacy_unrecognized_status:countFor(legacy,"app_scan_jobs","WHERE status IS NULL OR status NOT IN ('queued','running','complete','failed')")}:null;
  const rollback=contractsReady?rollbackFingerprint(previous,prev):{valid:false,active_releases:0,expected_members:0,actual_members:0};
  const operatorReviews=inventory.filter(row=>
    (currentOperatorReview.has(row.table)&&Number(row.previous_rows)>0)
    || (eitherArchiveOperatorReview.has(row.table)&&(Number(row.previous_rows)>0||Number(row.legacy_rows)>0))
  ).map(({table,classification,previous_rows,legacy_rows})=>({table,classification,previous_rows,legacy_rows}));
  const seeds=freshSlotSeeds(fresh,target);
  const nonempty=inventory.filter(row=>Number(row.fresh_rows)>0&&!(row.table==="app_scan_batch_slots"&&seeds.accepted))
    .map(row=>({table:row.table,rows:row.fresh_rows}));
  const batches={previous:batchQueueCounts(previous,prev),legacy:batchQueueCounts(legacy,old),fresh:batchQueueCounts(fresh,target)};
  const batchLinks={previous:batchIdentityParity(previous,prev),legacy:batchIdentityParity(legacy,old)};
  const reportLinks=contractsReady?reportLinkParity(previous,legacy,prev):null;
  const keyUsage={previous:keyUsageParity(previous,prev),legacy:keyUsageParity(legacy,old)};
  const blockers=[];
  if(unknown.length)blockers.push("Unknown metadata table classifications require operator review.");
  if(operatorReviews.length)blockers.push("Sensitive credentials, archive routing, admin/retention or external-action state require explicit operator disposition.");
  if(mismatches.length||!contractsReady)blockers.push("Missing or mismatched source/fresh schema contracts.");
  if(fullSchemaMismatches.length)blockers.push("Current and fresh snapshots must independently contain the full checked-in ordinary schema; matching incomplete subsets are not sufficient.");
  if(Object.values(fkViolations).some(n=>n===null||n>0))blockers.push("Foreign key parity violations or unavailable checks require resolution.");
  if(scans?.total||jobs?.total)blockers.push("Overlapping report/job IDs require explicit collision reconciliation; matching metadata alone is not proof of equal report or ACL.");
  if(subscribers?.unresolved_legacy_subscribers||subscribers?.ambiguous_legacy_subscribers)blockers.push("Unresolved historical subscriber identities require explicit review, never email matching.");
  if(guest?.previous.invalid||guest?.legacy.invalid)blockers.push("Invalid historical guest ACL metadata.");
  if(queue?.previous_running||queue?.previous_queued)blockers.push("Current queued or running jobs require drain/reconciliation before a writer binding switch.");
  if(queue?.previous_unrecognized_status)blockers.push("Current job status outside the known queued/running/complete/failed contract requires explicit reconciliation.");
  if(Object.values(batches).some(batch=>batch&&!batch.valid))blockers.push("Missing batch schema contracts require explicit review.");
  const currentBatch=batches.previous;
  if(currentBatch?.valid&&(currentBatch.queued_batches||currentBatch.running_batches||currentBatch.queued_items||currentBatch.active_items||currentBatch.queued_attempts||currentBatch.active_attempts||currentBatch.occupied_slots||currentBatch.slot_count!==2||currentBatch.unexpected_slot_ids))blockers.push("Current nonterminal batches, attempts or lease/slot configuration require explicit reconciliation; never replay archives.");
  if(Object.values(batchLinks).some(link=>link&&!link.valid))blockers.push("Batch item, attempt, exact report/job identity or subscriber ACL links are missing or contradictory.");
  if(Object.values(batchLinks).some(link=>link&&(link.report_identity_review_required||link.platform_link_review_required)))blockers.push("Batch registry and target-platform artifact identity cannot be proven by relational metadata alone; staged report identity parity required without body access in this planner.");
  if(reportLinks&&(!reportLinks.valid||reportLinks.invalid_notice_links||reportLinks.invalid_quality_case_links||reportLinks.invalid_review_pointers))blockers.push("Current correction notice or quality review references cannot be reconciled to exact historical identities.");
  if(keyUsage.previous&&!keyUsage.previous.valid)blockers.push("Current API key accounting has unresolved key associations requiring operator retention review; never create or revive a key to repair accounting.");
  if(seeds.present&&!seeds.accepted)blockers.push("Fresh target batch slot schema or idle seed rows differ from the exact documented 0021 initialization.");
  if(nonempty.length)blockers.push("Fresh target is not empty; refuse automatic overwrite or duplicate copy.");
  if(!rollback.valid)blockers.push("Current active release and exact members are not a verified rollback pointer.");
  return {
    status:blockers.length?"BLOCKED":schemaMode==="core_fixture"?"CORE_FIXTURE_ONLY":"READY_FOR_OPERATOR_REVIEW",activation_authorized:false,read_only_snapshot_checks:readOnlyChecks,
    schema_scope:schemaMode==="full"?"full_ordinary_schema":"core_fixture_only",full_schema_verified:Boolean(baseline&&!fullSchemaMismatches.length),
    full_schema_expected_tables:baseline?.size??null,full_schema_mismatches:fullSchemaMismatches,
    table_counts:inventory,unknown_table_count:unknown.length,operator_review_tables:operatorReviews,schema_mismatches:mismatches,missing_required_tables:missing,missing_identity_contracts:missingContracts,
    foreign_key_violation_counts:fkViolations,collision_counts:{reports:scans,jobs},subscriber_mapping_counts:subscribers,guest_acl_counts:guest,
    queue_counts:queue,batch_queue_counts:batches,batch_identity_counts:batchLinks,report_link_counts:reportLinks,key_usage_link_counts:keyUsage,fresh_schema_seeds:seeds,fresh_nonempty_tables:nonempty,rollback_pointer_fingerprints:{...rollback,previous_schema_sha256:schemaFingerprint(prev),legacy_schema_sha256:schemaFingerprint(old),fresh_schema_sha256:schemaFingerprint(target)},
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
