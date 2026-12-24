import { createHash } from "node:crypto";
import { durableReportShardName, createDurableReportShard } from "../durable-report-object-storage.mjs";
import { parseReportObjectMarker, decodeReportObject, MAX_COMPRESSED_BYTES } from "../cloudflare-report-object-storage.mjs";

export const CONTROL = "pilot-control-v1";
export const SLOTS = 500;
export const FIRST_PHASE_OPS = 100;
export const MAX_OPS = 1000;
export const PHYSICAL_LIMIT = 25_000_000;
export const CONTROL_PHYSICAL_LIMIT = 1_000_000;
const SHA = /^[0-9a-f]{64}$/;
const sha = input => createHash("sha256").update(input).digest("hex");
const check = (condition, message) => { if (!condition) throw Error(message); };
const validInt = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;

export function validateManifest(manifest) {
  check(manifest.entries.length===SLOTS,"expected 500 ordered slots");
  const keys=new Set();
  for (const [i,e] of manifest.entries.entries()) {
    check(e.slot===i && e.reportIndex===Math.floor(i/5) && e.kind===(i%5===0?"report":"preview"),"invalid slot order");
    check(parseReportObjectMarker(e)&&typeof e.compressedSha==="string"&&SHA.test(e.compressedSha),"invalid report marker or compressed digest");
    check(validInt(e.bytes,1,16*1024*1024)&&validInt(e.compressedBytes,1,16*1024*1024),"invalid bytes");
    check(!keys.has(e.key),"duplicate fixture object"); keys.add(e.key);
    check(e.shard===durableReportShardName(e.key),"invalid shard");
  }
  const shardNames=Array.from({length:16},(_,i)=>"report-archive-v1-"+i.toString(16));
  check(Object.keys(manifest.shards).length===16,"invalid shard capacity mapping");
  let sum=CONTROL_PHYSICAL_LIMIT;
  for(const name of shardNames) {
    const cap=manifest.shards[name];
    check(validInt(cap.payloadBytes,1,200_000_000)&&validInt(cap.physicalBytes,cap.payloadBytes,250_000_000),"invalid shard cap");
    const exact=manifest.entries.filter(e=>e.shard===name).reduce((n,e)=>n+e.compressedBytes,0);
    check(cap.payloadBytes===exact,"manifest payload discrepancy");
    sum+=cap.physicalBytes;
  }
  check(sum<=PHYSICAL_LIMIT,"pilot physical ceiling exceeded");
  return manifest;
}
export function verifyPilotEvidence(entry,body) {
  const parsed=parseReportObjectMarker(entry);
  check(parsed&&body instanceof Uint8Array&&body.byteLength===entry.compressedBytes&&sha(body)===entry.compressedSha,"invalid exact fixture marker or compressed body");
  const decoded=decodeReportObject(parsed,body);
  check(decoded!==null,"invalid exact raw fixture evidence");
  return decoded;
}

/** Never buffer a caller-controlled body beyond its exact admitted fixture size. */
export async function readBoundedPilotBody(request,expected) {
  check(validInt(expected,1,MAX_COMPRESSED_BYTES),"invalid admitted fixture size");
  if(request.headers.get("content-length")!==String(expected)||!request.body){
    if(request.body)try{await request.body.cancel();}catch{/* invalid input */}
    throw Error("invalid fixture size");
  }
  const reader=request.body.getReader(),body=new Uint8Array(expected);
  let offset=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.byteLength>0&&value.byteLength<=expected-offset,"fixture body exceeded admitted size or invalid chunk");
      body.set(value,offset);offset+=value.byteLength;
    }
    check(offset===expected,"fixture body shorter than admitted size");
    return body.buffer;
  }catch(error){
    // Cancel upstream on overflow, short body, or invalid stream; no
    // invocation of a controller has been made at this stage.
    try{await reader.cancel();}catch{/* preserve original failure */}
    throw error;
  }finally{reader.releaseLock();}
}
export function createPilotShard(storage,name,manifest) {
  const limit=manifest.shards[name]; check(limit,"unrecognized archive shard");
  const shard=createDurableReportShard(storage,name,{maxPayloadBytes:limit.payloadBytes,maxPhysicalBytes:limit.physicalBytes});
  const entry=slot=>{const e=manifest.entries[slot];check(e&&e.shard===name,"slot not assigned to shard");return e;};
  return {
    async putExact(slot,input) {
      const e=entry(slot), body=new Uint8Array(input);
      check(body.length===e.compressedBytes&&sha(body)===e.compressedSha,"not approved synthetic evidence");
      const result=await shard.putReportObject(e.key,body);
      check(result.created,"duplicate fixture write");return {slot,created:true};
    },
    async getExact(slot) {
      const e=entry(slot), result=await shard.readReportObject(e.key);
      check(result&&result.size===e.compressedBytes&&sha(new Uint8Array(result.bytes))===e.compressedSha,"missing or corrupt fixture");
      return result.bytes;
    },
    capacity(){return shard.capacity();},
  };
}
export function createPilotController(storage,namespace,manifest) {
  const sql=storage.sql;
  const first=(s,...a)=>sql.exec(s,...a).toArray()[0]??null;
  const tx=fn=>storage.transactionSync(fn);
  const cap=()=>check(validInt(sql.databaseSize,0,CONTROL_PHYSICAL_LIMIT),"controller storage exhausted");
  tx(()=>{
    if(!first("SELECT name FROM sqlite_schema WHERE type='table' AND name='pilot_state'")) {
      sql.exec("CREATE TABLE pilot_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),next_op INTEGER NOT NULL,phase INTEGER NOT NULL,inflight INTEGER NOT NULL,stats_done INTEGER NOT NULL)");
      sql.exec("INSERT INTO pilot_state VALUES(1,0,1,0,0)");
    }
    cap();
  });
  const state=()=>{
    const s=first("SELECT next_op,phase,inflight,stats_done FROM pilot_state WHERE singleton=1");
    check(s&&validInt(s.next_op,0,MAX_OPS)&&validInt(s.phase,1,2)&&validInt(s.inflight,0,1)&&validInt(s.stats_done,0,2),"pilot state unavailable");
    check((s.phase===2||s.next_op<=FIRST_PHASE_OPS)&&s.stats_done<=s.phase,"pilot state inconsistent");
    return s;
  };
  const reserve=fn=>tx(()=>{
    const s=state();check(s.inflight===0,"pilot stopped: reservation in flight or failed");
    fn(s); sql.exec("UPDATE pilot_state SET inflight=1 WHERE singleton=1");cap();return s;
  });
  return {
    async perform(slot,op,body) {
      check(validInt(slot,0,SLOTS-1)&&(op==="put"||op==="get"),"invalid operation");
      const e=manifest.entries[slot];check(e,"unknown slot");
      if(op==="put") check(body instanceof ArrayBuffer&&body.byteLength===e.compressedBytes,"wrong compressed size");
      const expected=slot*2+(op==="get"?1:0);
      const s=reserve(s=>{
        check(s.next_op===expected,"duplicate or out-of-order pilot operation");
        check(s.next_op<(s.phase===1?FIRST_PHASE_OPS:MAX_OPS),"phase closed");
      });
      // Reservation is durable before calling shard. A failure before
      // completion leaves the reservation; an acknowledgement lost after
      // commit may already have advanced state. Operator stops in both cases.
      await storage.sync();
      const stub=namespace.getByName(e.shard);
      const result=op==="put"?await stub.putExact(slot,body):await stub.getExact(slot);
      tx(()=>{
        const current=state();check(current.inflight===1&&current.next_op===s.next_op,"pilot reservation changed");
        sql.exec("UPDATE pilot_state SET next_op=?,inflight=0 WHERE singleton=1",s.next_op+1);cap();
      });
      await storage.sync();
      return result;
    },
    async stats(){
      const s=reserve(s=>{
        check(s.next_op===(s.phase===1?FIRST_PHASE_OPS:MAX_OPS)&&s.stats_done===s.phase-1,"stats unavailable or already measured");
      });
      await storage.sync();
      const shards={}, slots=s.next_op/2; let physical=sql.databaseSize;
      // Aggregate equality alone could hide a wrong shard placement.
      // Recompute exact admitted slot membership from the immutable manifest.
      const expectedByShard=Object.fromEntries(Object.keys(manifest.shards).map(name=>[name,{payloadBytes:0,objectCount:0}]));
      for(const entry of manifest.entries.slice(0,slots)){
        expectedByShard[entry.shard].payloadBytes+=entry.compressedBytes;
        expectedByShard[entry.shard].objectCount++;
      }
      for(const name of Object.keys(manifest.shards)) {
        const result=await namespace.getByName(name).capacity(),expected=expectedByShard[name];
        check(validInt(result.physicalBytes,0,manifest.shards[name].physicalBytes),"shard exceeded limit");
        check(result.payloadBytes===expected.payloadBytes&&result.objectCount===expected.objectCount,"pilot exact shard membership mismatch");
        shards[name]=result;physical+=result.physicalBytes;
      }
      check(physical<=PHYSICAL_LIMIT,"pilot physical cap exceeded");
      const expected=manifest.entries.slice(0,slots).reduce((n,e)=>n+e.compressedBytes,0);
      const payload=Object.values(shards).reduce((n,x)=>n+x.payloadBytes,0);
      const count=Object.values(shards).reduce((n,x)=>n+x.objectCount,0);
      check(payload===expected&&count===slots,"pilot shard counts or size mismatch");
      tx(()=>{
        const current=state();check(current.inflight===1&&current.next_op===s.next_op,"pilot stats reservation changed");
        sql.exec("UPDATE pilot_state SET stats_done=?,inflight=0 WHERE singleton=1",s.phase);cap();
      });await storage.sync();
      return {phase:s.phase,slots,payloadBytes:payload,physicalBytes:physical,shards};
    },
    async advance(){
      tx(()=>{
        const s=state();check(s.phase===1&&s.next_op===FIRST_PHASE_OPS&&s.stats_done===1&&s.inflight===0,"phase not verified");
        sql.exec("UPDATE pilot_state SET phase=2 WHERE singleton=1");cap();
      });await storage.sync();
      return {phase:2};
    },
  };
}
