import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reportStorageFixture } from "../benchmark-report-object-storage.mjs";
import { encodeReportObject } from "../cloudflare-report-object-storage.mjs";
import { durableReportShardName } from "../durable-report-object-storage.mjs";
import { validateManifest } from "./pilot-core.mjs";

const dir=dirname(fileURLToPath(import.meta.url));
const fixtureDir=join(dir,"prepared-fixture");
await mkdir(fixtureDir,{recursive:false}); // do not overwrite a previous run
const entries=[],shards={};
for(let i=0;i<16;i++)shards["report-archive-v1-"+i.toString(16)]={payloadBytes:0,physicalBytes:0};
for(let i=0;i<100;i++){
  const fixture=reportStorageFixture(i);
  for(const [j,json] of [fixture.report,...fixture.previews.map(p=>JSON.stringify(p))].entries()){
    const {marker,body}=encodeReportObject(json),slot=i*5+j,shard=durableReportShardName(marker.key);
    const entry={slot,reportIndex:i,kind:j?"preview":"report",...marker,compressedSha:createHash("sha256").update(body).digest("hex"),compressedBytes:body.byteLength,shard};
    entries.push(entry);shards[shard].payloadBytes+=entry.compressedBytes;
    await writeFile(join(fixtureDir,slot+".gz"),body,{flag:"wx"});
  }
}
for(const cap of Object.values(shards))cap.physicalBytes=Math.ceil(cap.payloadBytes*1.12)+65536;
const manifest=validateManifest({entries,shards});
await writeFile(join(dir,"pilot-manifest.mjs"),"export default "+JSON.stringify(manifest)+";\n",{flag:"wx"});
console.log(JSON.stringify({entries:entries.length,payloadBytes:entries.reduce((n,e)=>n+e.compressedBytes,0),physicalCap:1_000_000+Object.values(shards).reduce((n,s)=>n+s.physicalBytes,0)}));
