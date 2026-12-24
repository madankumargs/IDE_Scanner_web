// Optional localhost-only Workerd compatibility rehearsal. Not in production
// bindings or default CI; supply a locally installed Miniflare v5 entrypoint.
import { readFile } from "node:fs/promises";
import { isAbsolute, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const entrypoint = process.argv[2];
if (!entrypoint || !isAbsolute(entrypoint)) {
  throw new Error("Usage: node scripts/rehearse-durable-report-workerd.mjs /absolute/path/to/miniflare/dist/src/index.js");
}
const { Miniflare } = await import(pathToFileURL(entrypoint).href);
const worker = "import { DurableObject } from \"cloudflare:workers\";\nimport { randomBytes } from \"node:crypto\";\nimport {createDurableReportShard,createDurableReportBucket,durableReportShardName} from \"./durable-report-object-storage.mjs\";\nimport {encodeReportObject,stageReportObject,readReportObject} from \"./cloudflare-report-object-storage.mjs\";\nclass Base extends DurableObject { constructor(ctx,env,opts){super(ctx,env);this.archive=createDurableReportShard(ctx.storage,ctx.id.name,opts)} async putReportObject(k,b){return this.archive.putReportObject(k,b)} async readReportObject(k){return this.archive.readReportObject(k)} async capacity(){return this.archive.capacity()} }\nexport class Archive extends Base {}\nexport class Physical extends Base {constructor(ctx,env){super(ctx,env,{maxPhysicalBytes:32768})}}\nexport class Race extends Base {constructor(ctx,env){super(ctx,env,{maxPayloadBytes:64})}}\nfunction check(x,label){if(!x)throw Error(label)}\nexport default {async fetch(req,env){\n const payload='{\"fixture\":\"local-only\"}', bucket=createDurableReportBucket(env.ARCHIVE);\n const marker=await stageReportObject(bucket,payload);check(await readReportObject(bucket,marker)===payload,\"exact read\");\n const same=await stageReportObject(bucket,payload);check(same.key===marker.key,\"idempotent marker\");\n const cap=await env.ARCHIVE.getByName(durableReportShardName(marker.key)).capacity();check(cap.objectCount===1,\"idempotent object count\");\n const large=encodeReportObject(JSON.stringify({fixture:Buffer.concat(Array.from({length:4},()=>randomBytes(64*1024))).toString(\"base64\")}));\n const physical=createDurableReportBucket(env.PHYSICAL);\n let rejected=false;try{await physical.put(large.marker.key,large.body)}catch(e){rejected=/capacity exhausted/.test(e.message)}\n check(rejected,\"physical quota failure\");check(await physical.get(large.marker.key)===null,\"physical rollback object missing\");\n const post=await env.PHYSICAL.getByName(durableReportShardName(large.marker.key)).capacity();check(post.objectCount===0&&post.payloadBytes===0,\"physical rollback ledger\");\n const first=encodeReportObject('{\"i\":1}'); let second;\n for(let i=2;i<100;i++){const e=encodeReportObject(JSON.stringify({i,extra:\"abcdefghijklmnop\"}));if(durableReportShardName(e.marker.key)===durableReportShardName(first.marker.key)&&first.body.length+e.body.length>64&&e.body.length<=64){second=e;break}}\n check(second,\"race fixture\");const race=createDurableReportBucket(env.RACE);\n const results=await Promise.allSettled([race.put(first.marker.key,first.body),race.put(second.marker.key,second.body)]);\n check(results.filter(r=>r.status===\"fulfilled\").length===1,\"one winning write\");\n check(results.filter(r=>r.status===\"rejected\").length===1,\"one rejected write\");\n const final=await env.RACE.getByName(durableReportShardName(first.marker.key)).capacity();check(final.objectCount===1&&final.payloadBytes<=64,\"race cap\");\n const chunk=encodeReportObject(JSON.stringify({fixture:Buffer.concat(Array.from({length:48},()=>randomBytes(64*1024))).toString(\"base64\")}));await bucket.put(chunk.marker.key,chunk.body);check((await readReportObject(bucket,chunk.marker)).length===chunk.marker.bytes,\"chunk exact read\");\n return Response.json({exact:true,retry:true,physicalRollback:post,race:final,chunkBytes:chunk.body.length});}}";
const adapter = await readFile(new URL("./durable-report-object-storage.mjs", import.meta.url), "utf8");
const codec = await readFile(new URL("./cloudflare-report-object-storage.mjs", import.meta.url), "utf8");
const config = {
  "name": "local-do-rehearsal",
  "compatibilityDate": "2026-09-10",
  "compatibilityFlags": [
    "nodejs_compat"
  ],
  "env": {
    "ARCHIVE": {
      "type": "durable-object",
      "worker": "local-do-rehearsal",
      "exportName": "Archive"
    },
    "PHYSICAL": {
      "type": "durable-object",
      "worker": "local-do-rehearsal",
      "exportName": "Physical"
    },
    "RACE": {
      "type": "durable-object",
      "worker": "local-do-rehearsal",
      "exportName": "Race"
    }
  },
  "exports": {
    "Archive": {
      "type": "durable-object",
      "storage": "sqlite"
    },
    "Physical": {
      "type": "durable-object",
      "storage": "sqlite"
    },
    "Race": {
      "type": "durable-object",
      "storage": "sqlite"
    }
  }
};
config.manifest = {
  mainModule: "worker.mjs",
  modulesRoot: dirname(fileURLToPath(import.meta.url)),
  modules: {
    "worker.mjs": {type:"esm",contents:worker},
    "durable-report-object-storage.mjs": {type:"esm",contents:adapter},
    "cloudflare-report-object-storage.mjs": {type:"esm",contents:codec},
  },
};
const mf = new Miniflare({ workers: [{config}] });
try {
  const response = await mf.dispatchFetch("http://localhost/test", {method:"POST",body:'{"fixture":"local-only"}'});
  const result = await response.text();
  if (!response.ok) throw new Error(result);
  console.log(result);
} finally {
  await mf.dispose();
}
