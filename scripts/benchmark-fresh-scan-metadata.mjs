import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
const migrations = [
  "0003_private_guardrails.sql", "0005_guest_deep_scan_trials.sql", "0011_scan_runner_status.sql",
  "0012_scan_publication_releases.sql", "0013_publication_accuracy_gate.sql", "0014_scan_report_previews.sql", "0015_scan_report_chunks.sql",
];
const hash = text => createHash("sha256").update(text).digest("hex");
function objectPointer(id, bytes) {
  const sha256=hash(id);
  // Benchmark models pointer bytes only; this is not a real object or report.
  return JSON.stringify({format:"abscissa-report-gzip-v1",sha256,key:`reports/v1/${sha256}.json.gz`,bytes});
}

export function benchmarkFreshScanMetadata(count = 10000) {
  if (!Number.isSafeInteger(count) || count<1 || count>100000) throw new Error("count must be 1-100000");
  const db=new DatabaseSync(":memory:");
  const time=performance.now();
  const ts="2026-12-01T00:00:00.000Z", build="a".repeat(40), attestation="b".repeat(64);
  try {
    db.exec("PRAGMA foreign_keys=ON");
    for(const name of migrations)db.exec(readFileSync(new URL(`../d1/migrations/${name}`,import.meta.url),"utf8"));
    db.exec(readFileSync(new URL("../d1/fresh-scan-generation/001-metadata-indexes.sql",import.meta.url),"utf8"));
    // Core fixture's ordinary schema subset predates the dedicated current
    // claim index. Reproduce the real claim predicate's intended fresh index.
    db.exec("CREATE INDEX app_scan_jobs_fixture_claim_idx ON app_scan_jobs(status,expected_scanner_build,created_at)");
    const initialPages=db.prepare("PRAGMA page_count").get().page_count;
    const pageSize=db.prepare("PRAGMA page_size").get().page_size;
    const job=db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,lifecycle_stage,requester_hash,expected_scanner_build,target_platform,github_run_id,runner_id,attempt_count,created_at,updated_at,last_event_at) VALUES(?,?,?,'public_intelligence','complete','completed','canonical-public_intelligence',?,'universal',?,? ,1,?,?,?)");
    const report=db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)");
    const preview=db.prepare("INSERT INTO app_scan_report_previews(scan_id,path,content,content_sha256,truncated,created_at) VALUES(?,?,?,?,1,?)");
    const event=db.prepare("INSERT INTO app_scan_job_events(job_id,stage,event_type,detail_json,created_at) VALUES(?,?,?,?,?)");
    db.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES('fixture-release','fixture','fixture','fixture',?,?,?,1,?,'fixture','1',?)").run(build,count,count,ts,attestation);
    const member=db.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES('fixture-release',?,?,?,?)");
    const insertStarted=performance.now();
    db.exec("BEGIN");
    for(let i=1;i<=count;i++){
      const id=hash(`job-${i}`).slice(0,36),scan=hash(`scan-${i}`).slice(0,36),ext=`fixture.publisher-extension-${i}`,version=`1.0.${i%30}`,pkg=hash(`artifact-${i}`);
      job.run(id,ext,version,build,100000+i,`fixture-runner-${i%16}`,ts,ts,ts);
      report.run(scan,id,ext,version,pkg,objectPointer(scan,551092),ts);
      for(let p=0;p<4;p++)preview.run(scan,`src/module-${p}.js`,objectPointer(`${scan}-preview-${p}`,8486),hash(`preview-${scan}-${p}`),ts);
      event.run(id,"queued","canonical_created",JSON.stringify({extension_id:ext,version,scan_purpose:"public_intelligence",scanner_build:build}),ts);
      event.run(id,"dispatched","dispatch_accepted",JSON.stringify({github_run_id:100000+i}),ts);
      event.run(id,"running","claimed",JSON.stringify({runner_id:`fixture-runner-${i%16}`,scanner_build:build}),ts);
      event.run(id,"completed","result_published",JSON.stringify({scan_id:scan}),ts);
      member.run(scan,ext,version,pkg);
    }
    db.exec("COMMIT");
    const insertsMs=performance.now()-insertStarted;
    const pageCount=db.prepare("PRAGMA page_count").get().page_count;
    const freePages=db.prepare("PRAGMA freelist_count").get().freelist_count;
    const counts=Object.fromEntries(["app_scan_jobs","app_scan_reports","app_scan_report_previews","app_scan_job_events","app_scan_publication_release_reports","app_scan_report_chunks"].map(table=>[table,db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count]));
    const broadQuery="SELECT id FROM app_scan_jobs WHERE scan_purpose='public_intelligence' AND expected_scanner_build=? AND lower(extension_id)=lower(?) AND version=? AND status IN ('queued','running','complete')";
    const plan=db.prepare("EXPLAIN QUERY PLAN "+broadQuery).all(build,`FIXTURE.PUBLISHER-EXTENSION-${count}`,`1.0.${count%30}`).map(row=>row.detail);
    const cursorPlan=db.prepare("EXPLAIN QUERY PLAN SELECT scan_id FROM app_scan_reports WHERE (created_at,scan_id) < (?,?) ORDER BY created_at DESC,scan_id DESC LIMIT 100").all(ts,"z").map(row=>row.detail);
    let breakdown;
    try{breakdown=db.prepare("SELECT name,sum(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 12").all()}catch{/* SQLite builds without dbstat */}
    return {fixture:"fresh in-memory SQLite core scan schema, one full release, four preview pointers and four events per scan",count,counts,
      page_size:pageSize,page_count:pageCount,free_pages:freePages,initial_metadata_bytes:initialPages*pageSize,fresh_metadata_bytes:pageCount*pageSize,
      bytes_per_extension:Math.round((pageCount-initialPages)*pageSize/count),insert_and_index_ms:Math.round(insertsMs),
      elapsed_ms:Math.round(performance.now()-time),canonical_lookup_plan:plan,publication_cursor_plan:cursorPlan,
      ...(breakdown?{largest_tables_and_indexes:breakdown}:{}),
      limitations:"Synthetic SQLite measured page footprint, not remote D1 usage; excludes actual object payloads, full account/team/agent/catalog state, future report history, backups, provider telemetry and cache. No production reads or writes."};
  } finally {db.close()}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(benchmarkFreshScanMetadata(Number(process.argv[2]||10000)),null,2));
