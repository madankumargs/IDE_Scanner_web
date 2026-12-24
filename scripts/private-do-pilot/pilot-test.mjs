import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { reportStorageFixture } from "../benchmark-report-object-storage.mjs";
import { encodeReportObject,decodeReportObject } from "../cloudflare-report-object-storage.mjs";
import { durableReportShardName } from "../durable-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "../durable-report-object-storage.fixture.mjs";
import { createPilotController,createPilotShard,validateManifest } from "./pilot-core.mjs";
const entries=[],bodies=[],shards={};
for(let i=0;i<16;i++)shards["report-archive-v1-"+i.toString(16)]={payloadBytes:0,physicalBytes:0};
const sha=b=>createHash("sha256").update(Buffer.from(b)).digest("hex");
for(let i=0;i<100;i++){
  const fixture=reportStorageFixture(i);
  for(const [j,json] of [fixture.report,...fixture.previews.map(p=>JSON.stringify(p))].entries()){
    const {marker,body}=encodeReportObject(json),slot=i*5+j,shard=durableReportShardName(marker.key);
    entries.push({slot,reportIndex:i,kind:j?"preview":"report",...marker,compressedSha:sha(body),compressedBytes:body.byteLength,shard});
    bodies.push(body.buffer.slice(body.byteOffset,body.byteOffset+body.byteLength));
    shards[shard].payloadBytes+=body.byteLength;
  }
}
for(const cap of Object.values(shards))cap.physicalBytes=Math.ceil(cap.payloadBytes*1.12)+65536;
const manifest=validateManifest({entries,shards});
function local(){
  const f=createSqliteDurableArchiveFixture(),c=createSqliteDurableArchiveFixture(),cache=new Map();
  const namespace={getByName(name){if(!cache.has(name))cache.set(name,createPilotShard(f.getShard(name).storage,name,manifest));return cache.get(name);}};
  const control=createPilotController(c.getShard("report-archive-v1-0").storage,namespace,manifest);
  return {control,f,c,close(){f.close();c.close()}};
}
const good=local();
try{
  const {control}=good;
  await assert.rejects(control.advance(),/phase not verified/);
  await assert.rejects(control.perform(1,"put",bodies[1]),/out-of-order/);
  for(let i=0;i<500;i++){
    if(i===50){
      await assert.rejects(control.perform(i,"put",bodies[i]),/phase closed/);
      const first=await control.stats();assert.equal(first.slots,50);assert(first.physicalBytes<25_000_000);
      await assert.rejects(control.stats(),/already measured/);
      await control.advance();await assert.rejects(control.advance(),/phase not verified/);
      console.log(JSON.stringify({first}));
    }
    const receipt=await control.perform(i,"put",bodies[i]);assert.deepEqual(receipt,{slot:i,created:true});
    await assert.rejects(control.perform(i,"put",bodies[i]),/out-of-order/);
    const result=await control.perform(i,"get",null);
    assert.equal(sha(result),entries[i].compressedSha);assert.equal(Buffer.compare(Buffer.from(result),Buffer.from(bodies[i])),0);
    decodeReportObject(entries[i],new Uint8Array(result));
  }
  const final=await control.stats();assert.equal(final.slots,500);assert(final.physicalBytes<25_000_000);
  await assert.rejects(control.perform(499,"get",null),/out-of-order/);
  await assert.rejects(control.stats(),/already measured/);console.log(JSON.stringify({final}));
}finally{good.close();}
const bad=local();
try{
  const changed=bodies[0].slice(0);new Uint8Array(changed)[0]^=1;
  await assert.rejects(bad.control.perform(0,"put",changed),/not approved/);
  await assert.rejects(bad.control.perform(0,"put",bodies[0]),/reservation in flight/);
  const cold=createPilotController(bad.c.getShard("report-archive-v1-0").storage,{getByName(){throw Error("unexpected shard")}},manifest);
  await assert.rejects(cold.perform(0,"put",bodies[0]),/reservation in flight/);
  console.log("failure persists across cold reconstruction; no retry/reset");
}finally{bad.close();}
