import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { reportStorageFixture } from "../benchmark-report-object-storage.mjs";
import { encodeReportObject } from "../cloudflare-report-object-storage.mjs";
import { durableReportShardName } from "../durable-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "../durable-report-object-storage.fixture.mjs";
import { createPilotController,createPilotShard,validateManifest,verifyPilotEvidence } from "./pilot-core.mjs";
import { createPilotFetchHandler } from "./pilot-http.mjs";
const entries=[],bodies=[],rawPayloads=[],shards={};
for(let i=0;i<16;i++)shards["report-archive-v1-"+i.toString(16)]={payloadBytes:0,physicalBytes:0};
const sha=b=>createHash("sha256").update(Buffer.from(b)).digest("hex");
for(let i=0;i<100;i++){
  const fixture=reportStorageFixture(i);
  for(const [j,json] of [fixture.report,...fixture.previews.map(p=>JSON.stringify(p))].entries()){
    const {marker,body}=encodeReportObject(json),slot=i*5+j,shard=durableReportShardName(marker.key);
    entries.push({slot,reportIndex:i,kind:j?"preview":"report",...marker,compressedSha:sha(body),compressedBytes:body.byteLength,shard});
    bodies.push(body.buffer.slice(body.byteOffset,body.byteOffset+body.byteLength));
    rawPayloads.push(json);
    shards[shard].payloadBytes+=body.byteLength;
  }
}
for(const cap of Object.values(shards))cap.physicalBytes=Math.ceil(cap.payloadBytes*1.12)+65536;
const manifest=validateManifest({entries,shards});
assert.throws(()=>validateManifest({entries:[{...entries[0],format:"unapproved-format"},...entries.slice(1)],shards}),/invalid report marker/);
assert.throws(()=>verifyPilotEvidence({...entries[0],format:"unapproved-format"},new Uint8Array(bodies[0])),/invalid exact fixture marker/);
assert.throws(()=>verifyPilotEvidence({...entries[0],bytes:entries[0].bytes+1},new Uint8Array(bodies[0])),/invalid exact raw fixture/);
function local(alterCapacity=(name,value)=>value){
  const f=createSqliteDurableArchiveFixture(),c=createSqliteDurableArchiveFixture(),cache=new Map();
  const namespace={getByName(name){
    if(!cache.has(name)){
      const shard=createPilotShard(f.getShard(name).storage,name,manifest);
      cache.set(name,{...shard,capacity:()=>alterCapacity(name,shard.capacity())});
    }
    return cache.get(name);
  }};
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
    assert.equal(verifyPilotEvidence(entries[i],new Uint8Array(result)),rawPayloads[i]);
  }
  const final=await control.stats();assert.equal(final.slots,500);assert(final.physicalBytes<25_000_000);
  await assert.rejects(control.perform(499,"get",null),/out-of-order/);
  await assert.rejects(control.stats(),/already measured/);console.log(JSON.stringify({final}));
}finally{good.close();}
// Preserve aggregate totals while falsifying two per-shard counters;
// the phase stats gate must reject before allowing phase advance.
const wrongShard=local((name,value)=>{
  const delta=name==="report-archive-v1-0"?1:name==="report-archive-v1-1"?-1:0;
  return {...value,payloadBytes:value.payloadBytes+delta,objectCount:value.objectCount+delta};
});
try{
  for(let i=0;i<50;i++){
    await wrongShard.control.perform(i,"put",bodies[i]);
    await wrongShard.control.perform(i,"get",null);
  }
  await assert.rejects(wrongShard.control.stats(),/exact shard membership mismatch/);
  await assert.rejects(wrongShard.control.advance(),/phase not verified/);
}finally{wrongShard.close();}

const bad=local();
try{
  const changed=bodies[0].slice(0);new Uint8Array(changed)[0]^=1;
  await assert.rejects(bad.control.perform(0,"put",changed),/not approved/);
  await assert.rejects(bad.control.perform(0,"put",bodies[0]),/reservation in flight/);
  const cold=createPilotController(bad.c.getShard("report-archive-v1-0").storage,{getByName(){throw Error("unexpected shard")}},manifest);
  await assert.rejects(cold.perform(0,"put",bodies[0]),/reservation in flight/);
  console.log("failure persists across cold reconstruction; no retry/reset");
}finally{bad.close();}

// Deliberately deceptive content-length, overflow, short stream, bad
// header, and valid chunked body. Invalid transports must not obtain
// a controller stub or consume a durable admission.
{
  let lookups=0,admissions=0,cancelled=0;
  const e=entries[0],bytes=new Uint8Array(bodies[0]);
  const fakeEnv={PILOT_OBJECTS:{getByName(){lookups++;return {async perform(slot,op,body){admissions++;assert.equal(slot,0);assert.equal(op,"put");assert.deepEqual(new Uint8Array(body),bytes);return {slot,created:true};}};}}};
  const fetchHandler=createPilotFetchHandler(manifest);
  function request(chunks,length=String(e.compressedBytes)){
    return {url:"http://localhost/put/0",method:"POST",headers:new Headers({"content-length":length}),body:new ReadableStream({
      pull(controller){if(chunks.length)controller.enqueue(chunks.shift());else controller.close();},
      cancel(){cancelled++;}
    })};
  }
  // Include a further chunk so cancellation is observable on overflow.
  assert.equal((await fetchHandler(request([bytes,new Uint8Array(1),new Uint8Array(1)]),fakeEnv)).status,400);
  assert.equal(cancelled,1);
  assert.equal((await fetchHandler(request([bytes.subarray(0,bytes.length-1)]),fakeEnv)).status,400);
  assert.equal((await fetchHandler(request([bytes],String(bytes.length+1)),fakeEnv)).status,400);
  assert.equal(lookups,0);assert.equal(admissions,0);
  assert.equal((await fetchHandler(request([bytes.subarray(0,10),bytes.subarray(10)]),fakeEnv)).status,200);
  assert.equal(lookups,1);assert.equal(admissions,1);
  console.log("bounded ingress rejects overflow/short/false header before durable admission");
}
