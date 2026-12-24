// Optional localhost-only simulator, not in default CI. Requires an existing
// compatible Miniflare v5 installation; does not call Cloudflare.
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyPilotEvidence } from "./pilot-core.mjs";
const entry=process.argv[2];
if(!entry||!isAbsolute(entry))throw Error("Usage: node pilot-local-workerd.mjs /absolute/path/to/miniflare/dist/src/index.js");
const {Miniflare}=await import(pathToFileURL(entry).href);
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const manifest=(await import("./pilot-manifest.mjs")).default;
const files=["private-do-pilot/pilot-worker.mjs","private-do-pilot/pilot-core.mjs","private-do-pilot/pilot-http.mjs","private-do-pilot/pilot-manifest.mjs","durable-report-object-storage.mjs","cloudflare-report-object-storage.mjs"];
const modules=Object.fromEntries(await Promise.all(files.map(async f=>[f,{type:"esm",contents:await readFile(join(root,f),"utf8")}])));
const config={name:"local-do-pilot",compatibilityDate:"2026-09-10",compatibilityFlags:["nodejs_compat"],manifest:{mainModule:"private-do-pilot/pilot-worker.mjs",modulesRoot:root,modules},env:{PILOT_OBJECTS:{type:"durable-object",worker:"local-do-pilot",exportName:"PilotObject"}},exports:{PilotObject:{type:"durable-object",storage:"sqlite"}}};
const mf=new Miniflare({workers:[{config}]});
try{
  for(let i=0;i<50;i++){
    const body=await readFile(join(root,"private-do-pilot","prepared-fixture",i+".gz"));
    const put=await mf.dispatchFetch("http://localhost/put/"+i,{method:"POST",body,headers:{"content-length":String(body.length)}});
    if(!put.ok)throw Error("put slot "+i+" "+await put.text());
    const result=await mf.dispatchFetch("http://localhost/get/"+i);
    if(!result.ok)throw Error("get slot "+i+" "+await result.text());
    const raw=verifyPilotEvidence(manifest.entries[i],body),verified=Buffer.from(await result.arrayBuffer());
    if(!verified.equals(body)||verifyPilotEvidence(manifest.entries[i],verified)!==raw)throw Error("readback mismatch "+i);
  }
  const response=await mf.dispatchFetch("http://localhost/stats",{method:"POST"});
  const stats=await response.json();
  if(!response.ok||stats.slots!==50||stats.phase!==1)throw Error("phase stats mismatch");
  console.log(JSON.stringify({phase:stats.phase,slots:stats.slots,bytes:stats.payloadBytes,physical:stats.physicalBytes}));
}finally{await mf.dispose();}
