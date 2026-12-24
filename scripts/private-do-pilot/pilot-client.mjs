import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname,join } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "./pilot-manifest.mjs";
import { decodeReportObject } from "../cloudflare-report-object-storage.mjs";
import { validateManifest } from "./pilot-core.mjs";

validateManifest(manifest);
const dir=dirname(fileURLToPath(import.meta.url));
const phase=process.argv[2];
if(!["10","90"].includes(phase))throw Error("Usage: node pilot-client.mjs 10|90 (phase 90 only after explicit metrics approval)");
const first=phase==="10"?0:50,last=phase==="10"?50:500;
const deadline=Date.now()+20*60*1000;
const sha=b=>createHash("sha256").update(b).digest("hex");
const call=async(path,options={})=>{
  if(Date.now()>=deadline)throw Error("deadline exceeded: stop without retry");
  const r=await fetch("http://127.0.0.1:8787"+path,{...options,signal:AbortSignal.timeout(10_000)});
  if(!r.ok)throw Error("pilot stopped "+r.status);
  return r;
};
if(phase==="90"){
  const r=await call("/advance",{method:"POST"});
  if((await r.json()).phase!==2)throw Error("phase gate denied");
}
for(let slot=first;slot<last;slot++){
  const entry=manifest.entries[slot],body=await readFile(join(dir,"prepared-fixture",slot+".gz"));
  if(sha(body)!==entry.compressedSha||body.length!==entry.compressedBytes)throw Error("local fixture altered");
  const accepted=await call("/put/"+slot,{method:"POST",body,headers:{"content-type":"application/octet-stream"}});
  const receipt=await accepted.json();
  if(receipt.slot!==slot||receipt.created!==true)throw Error("receipt mismatch");
  const verified=Buffer.from(await(await call("/get/"+slot)).arrayBuffer());
  if(sha(verified)!==entry.compressedSha||!verified.equals(body))throw Error("remote exact byte mismatch");
  decodeReportObject(entry,verified);
  if(slot%5===4)console.log(JSON.stringify({report:entry.reportIndex,verified:true}));
}
const stats=await (await call("/stats",{method:"POST"})).json();
if(stats.slots!==last||stats.phase!==(phase==="10"?1:2))throw Error("stats mismatch");
console.log(JSON.stringify({stats}));
