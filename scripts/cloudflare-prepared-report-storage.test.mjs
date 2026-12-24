import { describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { compactCloudflareBundle } from "./report-compaction-v1.mjs";
import { prepareReportObjects } from "./prepared-report-protocol-v1.mjs";
import { preparedContractFixture } from "./prepared-report-fixture-v1.mjs";
import { stagePreparedReportObjects, verifyPreparedReportObjects } from "./cloudflare-prepared-report-storage.mjs";
import { readReportObject } from "./cloudflare-report-object-storage.mjs";

function bucket() {
  const objects = new Map();
  return {
    objects,
    get: vi.fn(async key => {
      const body=objects.get(key);
      return body ? {size:body.length,arrayBuffer:async()=>Uint8Array.from(body).buffer} : null;
    }),
    put: vi.fn(async(key,body)=>{objects.set(key,Uint8Array.from(body));}),
  };
}
function fixture(purpose = "public_intelligence") {
  const bundle=preparedContractFixture();
  const compacted=compactCloudflareBundle(bundle,purpose);
  return {payload:prepareReportObjects(bundle,purpose),json:JSON.stringify(compacted.bundle),previews:compacted.previews,bundle};
}

describe("cross-repo report preparation and zero-trust object staging",()=>{
  it("matches immutable public/private compaction parity vectors including UTF-16 clipping",()=>{
    const pub=fixture(),priv=fixture("user_request");
    expect(pub.payload.report).toMatchObject({raw_bytes:246345,raw_sha256:"2b6817b11643f3810d588f3898945f1733abf17fa9d0d862685c899ce82b4577"});
    expect(priv.payload.report).toMatchObject({raw_bytes:246410,raw_sha256:"dc8a39df584ece2534c2873841b68e51ab675b7e002609fb3dd685e01da10a8b"});
    expect(pub.payload.previews.map(p=>({path:p.path,bytes:p.raw_bytes,sha:p.raw_sha256}))).toEqual([
      {path:"src/a.js",bytes:27,sha:"db3c84574fc0c1bece7c0df9b8e56c9d5aa0fe9a135fc361b923a60fcb861faa"},
      {path:"src/b.js",bytes:8199,sha:"eef7f3b40fc5fed2ea159ad6768bc04bbe28a434a8e2b4e91b77a5f9b63465c1"},
      {path:"src/c.js",bytes:11,sha:"3fc83e090caeaed4d6513616095c557d1977f7a6a94e3a360a6c3e1313024039"},
      {path:"src/d.js",bytes:11,sha:"fa1073432a97ba853339aaf2ea22bbcbd45d2677c11db007f06c6c11e0673eea"},
    ]);
    const publicDetail=JSON.parse(pub.json).extensions["2"],privateDetail=JSON.parse(priv.json).extensions["2"];
    expect(publicDetail.artifact_inventory.files).toHaveLength(2000);
    expect(publicDetail.artifact_inventory.file_count).toBe(2010);
    expect(publicDetail.findings[0]).not.toHaveProperty("evidence");
    expect(publicDetail.evidence.static).not.toHaveProperty("raw");
    expect(privateDetail.findings[0]).toHaveProperty("evidence");
    expect(privateDetail.evidence.static).toHaveProperty("raw");
    expect(verifyPreparedReportObjects(pub.payload,pub.json,pub.previews).report.marker.sha256).toBe(pub.payload.report.raw_sha256);
  });

  it("verifies exact bytes and derives keys before any bucket access, without trusting metadata or purpose",async()=>{
    const {payload,json,previews,bundle}=fixture();
    const badCandidates=[
      {...payload,compaction:"unknown-version"},
      {...payload,report:{...payload.report,key:"attacker/object"}},
      {...payload,report:{...payload.report,raw_sha256:"f".repeat(64)}},
      {...payload,report:{...payload.report,gzip_base64:payload.report.gzip_base64+"\n"}},
      {...payload,report:{...payload.report,gzip_base64:gzipSync("x".repeat(2*1024*1024)).toString("base64")}},
      {...payload,previews:[...payload.previews.slice(0,-1),{...payload.previews.at(-1),gzip_base64:gzipSync('"different"').toString("base64")}]},
      {...payload,previews:[...payload.previews.slice(0,-1),{...payload.previews.at(-1),path:"src/other.js"}]},
      prepareReportObjects(bundle,"user_request"),
    ];
    for(const bad of badCandidates){
      const store=bucket();
      await expect(stagePreparedReportObjects(store,bad,json,previews)).rejects.toThrow(/do not match/);
      expect(store.get).not.toHaveBeenCalled();
      expect(store.put).not.toHaveBeenCalled();
    }
  });

  it("persists the validated scanner bytes, requires durable readback and is idempotent",async()=>{
    const {payload,json,previews}=fixture();
    const store=bucket();
    const markers=await stagePreparedReportObjects(store,payload,json,previews);
    expect(markers.report.key).toBe(`reports/v1/${payload.report.raw_sha256}.json.gz`);
    expect(Buffer.from(store.objects.get(markers.report.key)).toString("base64")).toBe(payload.report.gzip_base64);
    expect(await readReportObject(store,markers.report)).toBe(json);
    for(let i=0;i<previews.length;i++)expect(await readReportObject(store,markers.previews[i])).toBe(JSON.stringify(previews[i].content));
    expect(await stagePreparedReportObjects(store,payload,json,previews)).toEqual(markers);
    expect(store.put).toHaveBeenCalledTimes(5);
    // Another valid compressed representation of the same raw object is safe
    // to reuse, while corruption is not overwritten.
    store.objects.set(markers.report.key,gzipSync(json,{level:1}));
    expect(await stagePreparedReportObjects(store,payload,json,previews)).toEqual(markers);
    expect(store.put).toHaveBeenCalledTimes(5);
    store.objects.set(markers.report.key,gzipSync("wrong"));
    await expect(stagePreparedReportObjects(store,payload,json,previews)).rejects.toMatchObject({status:503});
    expect(store.put).toHaveBeenCalledTimes(5);
    const missing=bucket();
    missing.put.mockResolvedValueOnce(undefined);
    await expect(stagePreparedReportObjects(missing,payload,json,previews)).rejects.toMatchObject({status:503});
    const transient=bucket();
    transient.get.mockRejectedValueOnce(new Error("fixture backend outage"));
    await expect(stagePreparedReportObjects(transient,payload,json,previews)).rejects.toMatchObject({status:503});
  });
});

// Node scanner prepares the gzip bytes; local Workerd recomputes compact
// evidence and verifies/persists them under the deployed compatibility flags.
it("verifies Node-prepared objects in the actual Cloudflare Worker runtime", async () => {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const payload = prepareReportObjects(preparedContractFixture(), "public_intelligence");
  const sources = ["report-compaction-v1.mjs","prepared-report-protocol-v1.mjs","cloudflare-prepared-report-storage.mjs","cloudflare-report-object-storage.mjs","prepared-report-fixture-v1.mjs"];
  const modules = [{
    type: "ESModule", path: "entry.mjs", contents: `
      import { compactCloudflareBundle } from "./report-compaction-v1.mjs";
      import { stagePreparedReportObjects } from "./cloudflare-prepared-report-storage.mjs";
      import { preparedContractFixture } from "./prepared-report-fixture-v1.mjs";
      export default { async fetch(request,env) {
        const p=JSON.parse(env.PREPARED_JSON),c=compactCloudflareBundle(preparedContractFixture(),"public_intelligence");
        const objects=new Map();let puts=0;
        const bucket={get:async key=>objects.has(key)?{size:objects.get(key).length,arrayBuffer:async()=>Uint8Array.from(objects.get(key)).buffer}:null,
          put:async(key,body)=>{puts++;objects.set(key,body)}};
        const a=await stagePreparedReportObjects(bucket,p,JSON.stringify(c.bundle),c.previews);
        const r=await stagePreparedReportObjects(bucket,p,JSON.stringify(c.bundle),c.previews);
        return Response.json({sha:a.report.sha256,previews:a.previews.length,repeat:a.report.key===r.report.key,puts});
      }};
    `,
  }, ...sources.map(path => ({type:"ESModule",path,contents:readFileSync(new URL("./"+path,import.meta.url),"utf8")}))];
  const mf=new Miniflare(await convertV4MiniflareOptions({
    modules,bindings:{PREPARED_JSON:JSON.stringify(payload)},compatibilityDate:"2026-09-10",
    compatibilityFlags:["nodejs_compat","allow_importable_env","global_fetch_strictly_public"],
  }));
  try {
    const response=await mf.dispatchFetch("http://fixture");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({sha:"2b6817b11643f3810d588f3898945f1733abf17fa9d0d862685c899ce82b4577",previews:4,repeat:true,puts:5});
  } finally { await mf.dispose(); }
},30_000);
