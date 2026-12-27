import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe,it,expect } from 'vitest';
import { SCHEMA,RESERVE_SQL,CLEANUP_SQL,reservation,reserve } from './weighted-budget.mjs';

const dayMs=86400000;
const input=(overrides={})=>({key:'fixture',workspace:'bench',kind:'single',nowMs:10*dayMs,caps:{key:16,workspace:24,global:32},...overrides});
const adapter=db=>({prepare:sql=>({bind:(...params)=>({all:async()=>({success:true,results:db.prepare(sql).all(...params)})})})});
const rows=db=>db.prepare('SELECT * FROM rehearsal_gate_budget ORDER BY day,scope,subject').all();
describe('offline weighted gate reservation',()=>{
 it('reserves all levels or none, including shared workspace and global exhaustion',async()=>{
  const db=new DatabaseSync(':memory:');try{db.exec(SCHEMA);const a=adapter(db);
  expect((await reserve(a,input())).allowed).toBe(true);
  expect((await reserve(a,input())).allowed).toBe(true);
  const before=rows(db);expect((await reserve(a,input())).allowed).toBe(false);expect(rows(db)).toEqual(before);
  expect((await reserve(a,input({key:'second'}))).allowed).toBe(true);
  const next=rows(db);expect((await reserve(a,input({key:'third'}))).allowed).toBe(false);expect(rows(db)).toEqual(next);
  expect((await reserve(a,input({key:'third',workspace:'other'}))).allowed).toBe(true);
  const full=rows(db);expect((await reserve(a,input({key:'fourth',workspace:'other'}))).allowed).toBe(false);expect(rows(db)).toEqual(full);
  }finally{db.close();}
 });
 it('charges documented #202 weights and fails closed on invalid inputs or receipts',async()=>{
  const db=new DatabaseSync(':memory:');try{db.exec(SCHEMA);const a=adapter(db);
  const bulk=input({kind:'bulk',caps:{key:500,workspace:500,global:500}});
  expect((await reserve(a,bulk)).allowed).toBe(true);expect(rows(db).map(r=>r.units)).toEqual([500,500,500]);
  const before=rows(db);
  for(const bad of [input({key:''}),input({caps:{}}),input({nowMs:NaN}),input({kind:'constructor'})]) expect((await reserve(a,bad)).allowed).toBe(false);
  expect(rows(db)).toEqual(before);
  expect((await reserve({prepare:()=>({bind:()=>({all:async()=>({success:true,results:[{scope:'global'}]})})})},input())).allowed).toBe(false);
  expect((await reserve({prepare:()=>{throw Error('storage');}},input())).allowed).toBe(false);
  }finally{db.close();}
 });
 it('uses UTC boundaries, refuses stale or future state and bounds cleanup',async()=>{
  const db=new DatabaseSync(':memory:');try{db.exec(SCHEMA);const a=adapter(db);
  const first=await reserve(a,input({nowMs:11*dayMs-1}));expect(first.resetAtMs).toBe(11*dayMs);
  expect((await reserve(a,input({nowMs:11*dayMs}))).allowed).toBe(true);
  expect((await reserve(a,input({nowMs:10*dayMs}))).allowed).toBe(false);
  expect((await reserve(a,input({nowMs:12*dayMs}))).allowed).toBe(false);
  const seed=db.prepare("INSERT INTO rehearsal_gate_budget VALUES(9,'key',?,8)");
  for(let i=0;i<1005;i++)seed.run('fixture'+i);
  expect(db.prepare(CLEANUP_SQL).run(12).changes).toBe(1000);
  expect((await reserve(a,input({nowMs:12*dayMs}))).allowed).toBe(false);
  expect(db.prepare(CLEANUP_SQL).run(12).changes).toBe(8);
  expect((await reserve(a,input({nowMs:12*dayMs}))).allowed).toBe(true);
  }finally{db.close();}
 });
 it('serializes competing weighted reservations over independent SQLite connections',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'synthetic-budget-')),path=join(dir,'fixture.db');
  const db=new DatabaseSync(path);try{db.exec(SCHEMA);
  const code=`const {workerData,parentPort}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(workerData.path);db.exec('PRAGMA busy_timeout=5000');
    const rows=db.prepare(workerData.sql).all(...workerData.params);db.close();parentPort.postMessage(rows.length);`;
  const requests=Array.from({length:12},(_,i)=>new Promise((resolve,reject)=>{
   const params=reservation(input({key:'key'+i,workspace:i%2?'w1':'w2',caps:{key:8,workspace:24,global:32}})).params;
   const worker=new Worker(code,{eval:true,workerData:{path,sql:RESERVE_SQL,params}});
   worker.once('message',resolve);worker.once('error',reject);
  }));
  const results=await Promise.all(requests);
  expect(results.every(n=>n===0||n===3)).toBe(true);expect(results.filter(n=>n===3)).toHaveLength(4);
  const state=rows(db);expect(state.filter(r=>r.scope==='key').reduce((s,r)=>s+r.units,0)).toBe(32);
  expect(state.filter(r=>r.scope==='workspace').reduce((s,r)=>s+r.units,0)).toBe(32);
  expect(state.filter(r=>r.scope==='workspace').every(r=>r.units<=24)).toBe(true);
  expect(state.find(r=>r.scope==='global').units).toBe(32);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
 },15000);
});
