import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "vitest";
import { SCHEMA, RECOVER, CLAIM, FINISH, FANOUT_PAGE, FANOUT_DONE, NEXT_FANOUT, FIRST_FANOUT, ADD_WATCH, WATCH_STATUS } from "./watch-scheduler.mjs";
const market="vs-marketplace", open="openvsx", id="fixture.same";
function fixture(){const db=new DatabaseSync(":memory:");db.exec(SCHEMA);return db;}
function seed(db,registry,ext,due=0){db.prepare("INSERT INTO identity(registry,extension_id,due) VALUES(?,?,?)").run(registry,ext,due);}
test("10k watches are deduplicated and fanout pages have a monotonic, replay-safe checkpoint",()=>{
 const db=fixture();try{
 seed(db,market,id);seed(db,open,id);
 db.exec("BEGIN");for(let i=0;i<10000;i++)db.prepare(ADD_WATCH).run(market,id,"team"+String(i).padStart(5,"0"));db.prepare(ADD_WATCH).run(open,id,"team1");db.exec("COMMIT");
 assert.equal(db.prepare(CLAIM).all(market,100,1).length,1);
 assert.equal(db.prepare(CLAIM).all(market,100,1).length,0);
 assert.equal(db.prepare(CLAIM).all(open,100,1).length,1);
 assert.equal(db.prepare(FINISH).all(market,id,1,"2.0",2,1000)[0].generation,1);
 assert.equal(db.prepare(FINISH).all(open,id,1,"3.0",2,1000)[0].generation,1);
 assert.equal(db.prepare(WATCH_STATUS).get(market,id,"team09999",3).status,"deferred");
 const first=db.prepare(FIRST_FANOUT).get();
 const second=db.prepare(NEXT_FANOUT).get(first.registry,first.extension_id);
 assert.notEqual(first.registry,second.registry);
 assert.equal(db.prepare(FANOUT_PAGE).all(open,id,1).length,1);
 assert.equal(db.prepare(FANOUT_DONE).all(open,id,1).length,1);
 assert.equal(db.prepare(FANOUT_DONE).all(market,id,1).length,0);
 assert.equal(db.prepare(FANOUT_PAGE).all(market,id,0).length,0);
 const seen=new Set();for(let i=0;i<100;i++){
  const rows=db.prepare(FANOUT_PAGE).all(market,id,1);
  assert.equal(rows.length,100);
  assert.ok(Buffer.byteLength(JSON.stringify(rows))<10000);
  for(const row of rows){assert.ok(!seen.has(row.team));seen.add(row.team);}
 }
 assert.equal(seen.size,10000);
 assert.equal(db.prepare(FANOUT_PAGE).all(market,id,1).length,0);
 assert.equal(db.prepare(FANOUT_DONE).all(market,id,1).length,1);
 assert.equal(db.prepare(WATCH_STATUS).get(market,id,"team09999",3).observed,"2.0");
 assert.equal(db.prepare(WATCH_STATUS).get(open,id,"team1",3).observed,"3.0");
 assert.equal(db.prepare(WATCH_STATUS).get(market,id,"team09999",1000).status,"deferred");
 }finally{db.close();}
});
test("provider pages rotate and expired holders cannot commit; failed lookup is unknown",()=>{
 const db=fixture();try{
 for(let i=0;i<90;i++){seed(db,market,"fixture."+String(i).padStart(3,"0"));seed(db,open,"fixture."+String(i).padStart(3,"0"));}
 const a=db.prepare(CLAIM).all(market,10,1);assert.equal(a.length,80);
 const b=db.prepare(CLAIM).all(open,10,1);assert.equal(b.length,8);
 assert.equal(db.prepare(RECOVER).all(10).length,8);
 const recovered=db.prepare(CLAIM).all(open,20,10);
 assert.ok(recovered.length<=8);
 // A stale holder cannot complete an expired lease, even before recovery.
 assert.equal(db.prepare(FINISH).all(market,a[0].extension_id,1,"2.0",10,1000).length,0);
 const current=recovered.find(r=>r.fence===2);
 assert.ok(current);
 db.prepare(ADD_WATCH).run(current.registry,current.extension_id,"team");
 assert.equal(db.prepare(FINISH).all(current.registry,current.extension_id,current.fence,null,11,1000).length,1);
 assert.equal(db.prepare(WATCH_STATUS).get(current.registry,current.extension_id,"team",12).status,"unknown");
 }finally{db.close();}
});
test("new memberships initialize current generation; unchanged observation requires no fanout",()=>{
 const db=fixture();try{
 seed(db,market,id);db.prepare(ADD_WATCH).run(market,id,"old");
 db.prepare(CLAIM).all(market,100,1);db.prepare(FINISH).all(market,id,1,"2.0",2,10);
 db.prepare(ADD_WATCH).run(market,id,"new");
 assert.equal(db.prepare(FANOUT_PAGE).all(market,id,1).length,1);
 assert.equal(db.prepare(FANOUT_DONE).all(market,id,1).length,1);
 db.prepare(CLAIM).all(market,100,10);assert.equal(db.prepare(FINISH).all(market,id,2,"2.0",11,20)[0].phase,"ready");
 assert.equal(db.prepare(FANOUT_PAGE).all(market,id,1).length,0);
 db.prepare(CLAIM).all(market,100,20);db.prepare(FINISH).all(market,id,3,null,21,30);
 assert.equal(db.prepare(WATCH_STATUS).get(market,id,"new",22).status,"unknown");
 assert.equal(db.prepare(WATCH_STATUS).get(market,id,"new",22).observed,"2.0");
 }finally{db.close();}
});
test("oldest-due rotation serves the remaining provider identities before refreshed ones",()=>{
 const db=fixture();try{
  for(let i=0;i<90;i++)seed(db,market,"fixture."+String(i).padStart(3,"0"));
  const first=db.prepare(CLAIM).all(market,100,1);
  for(const r of first)db.prepare(FINISH).all(market,r.extension_id,r.fence,null,2,1000);
  const rest=db.prepare(CLAIM).all(market,100,3);
  assert.equal(rest.length,10);assert.ok(rest.every(r=>!first.some(x=>x.extension_id===r.extension_id)));
  const plan=db.prepare("EXPLAIN QUERY PLAN SELECT team FROM watch WHERE registry=? AND extension_id=? AND applied_generation<? ORDER BY applied_generation,team LIMIT 100").all(market,id,1);
  assert.ok(plan.some(row=>row.detail.includes("pending_watch")));
 }finally{db.close();}
});
