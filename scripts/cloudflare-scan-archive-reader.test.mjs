
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createScanArchivePointer, hashArchiveText } from "./scan-archive-pointer-v1.mjs";
import { configuredScanArchiveReader } from "./cloudflare-scan-archive-reader.mjs";
import { hydrateReportRows } from "./cloudflare-report-pages.mjs";

test("publication reads exact bodies from two read-only archive generations, preserving metadata", async () => {
  const dbs = new Map(["previous-db","legacy-db"].map(name=>[name,new DatabaseSync(":memory:")]));
  const calls=[];
  const artifact="d".repeat(64);
  const identity=id=>({scan_id:id,extension_id:"fixture.example",version:"1.0.0",artifact_sha256:artifact});
  const report=id=>JSON.stringify({extensions:[{...identity(id),artifact_identity:{extension_id:"fixture.example",version:"1.0.0",sha256:artifact},findings:[{id}]}]});
  const row=(id,generation)=>({...identity(id),report_json:JSON.stringify(createScanArchivePointer(generation,identity(id),report(id))),job_id:"job-"+id});
  const query=(name,sql)=>{calls.push(name);assert.match(sql.trim(),/^SELECT /);return dbs.get(name).prepare(sql).all()};
  try {
    for(const [name,db] of dbs){
      db.exec("CREATE TABLE app_scan_reports(scan_id TEXT PRIMARY KEY,extension_id TEXT,version TEXT,artifact_sha256 TEXT,report_json TEXT); CREATE TABLE app_scan_report_chunks(scan_id TEXT,chunk_index INTEGER,content TEXT)");
      const id=name==="previous-db"?"old-a":"old-b", raw=report(id);
      const stored=name==="previous-db"?JSON.stringify({chunked:true,chunk_count:2,sha256:hashArchiveText(raw)}):raw;
      db.prepare("INSERT INTO app_scan_reports VALUES(?,?,?,?,?)").run(id,"fixture.example","1.0.0",artifact,stored);
      if(name==="previous-db"){
        db.prepare("INSERT INTO app_scan_report_chunks VALUES(?,?,?)").run(id,0,raw.slice(0,25));
        db.prepare("INSERT INTO app_scan_report_chunks VALUES(?,?,?)").run(id,1,raw.slice(25));
      }
      db.exec("PRAGMA query_only=ON");
    }
    const env={CLOUDFLARE_PREVIOUS_SCAN_DATABASE:"previous-db",CLOUDFLARE_LEGACY_SCAN_DATABASE:"legacy-db"};
    const read=configuredScanArchiveReader("fresh-db",undefined,env,query);
    const rows=[row("old-a","previous"),row("old-b","legacy"),{...identity("current"),report_json:report("current")}];
    const hydrated=[];
    for await(const r of hydrateReportRows(rows,()=>{throw Error("unexpected fresh chunk fetch")},undefined,read))hydrated.push(r);
    assert.deepEqual(hydrated,rows.map(r=>({...r,report_json:report(r.scan_id)})));
    assert.deepEqual(calls,["previous-db","previous-db","legacy-db"]);
    calls.length=0;
    assert.equal((await read({...rows[0],artifact_sha256:"e".repeat(64)})).report_json,"");
    assert.deepEqual(calls,[]);
    const wrong={...rows[0],report_json:JSON.stringify({...JSON.parse(rows[0].report_json),generation:"legacy"})};
    assert.equal((await read(wrong)).report_json,"");
    assert.deepEqual(calls,["legacy-db"]);
    const corrupt={...rows[0],report_json:JSON.stringify({...JSON.parse(rows[0].report_json),report_sha256:"e".repeat(64)})};
    assert.equal((await read(corrupt)).report_json,"");
    let noConfig;
    for await(const r of hydrateReportRows([rows[0]],()=>[],undefined,configuredScanArchiveReader("fresh-db",undefined,{},query)))noConfig=r;
    assert.equal(noConfig.report_json,"");
    assert.throws(()=>configuredScanArchiveReader("previous-db",undefined,env,query),/ambiguous/);
    assert.throws(()=>configuredScanArchiveReader("fresh-db",undefined,{...env,CLOUDFLARE_LEGACY_SCAN_DATABASE:"previous-db"},query),/ambiguous/);
    await assert.rejects(configuredScanArchiveReader("fresh-db",undefined,env,()=>{throw Error("fixture unavailable")})(rows[0]),/fixture unavailable/);
  } finally {for(const db of dbs.values())db.close();}
});
