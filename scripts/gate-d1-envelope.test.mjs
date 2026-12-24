import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, vi } from "vitest";
const mocks=vi.hoisted(()=>({context:vi.fn()}));
vi.mock("@opennextjs/cloudflare",()=>({getCloudflareContext:mocks.context}));
vi.mock("next/cache",()=>({unstable_cache:fn=>fn}));
import { getCloudflareRegistryGateEvidence } from "../lib/cloudflareRegistry";
const header={release_id:"rel",policy_version:"p",ruleset_version:"r",score_schema_version:"s",scanner_build:"1".repeat(40),
 accuracy_gate_corpus_id:"corpus",accuracy_gate_corpus_version:"v1",accuracy_gate_sha256:"a".repeat(64)};
const item={scan_id:"s",extension_id:"publisher.name",version:"1",artifact_sha256:"b".repeat(64),decision:"allow",coverage_percent:100,
 analysis_coverage:{required_providers_complete:true},registry:"vs-marketplace",artifact_identity:{registry:"vs-marketplace"}};
function local(){
 const sqlite=new DatabaseSync(":memory:");const envelope=[];
 sqlite.exec("CREATE TABLE registry_publication_state(state_key TEXT PRIMARY KEY,publication_id TEXT); INSERT INTO registry_publication_state VALUES('active','generation-1'); CREATE TABLE registry_section_chunks_v2(publication_id TEXT,section TEXT,chunk_index INTEGER,payload TEXT,PRIMARY KEY(publication_id,section,chunk_index)); CREATE TABLE registry_product_chunks_v2(publication_id TEXT,extension_id TEXT,chunk_index INTEGER,payload TEXT,PRIMARY KEY(publication_id,extension_id,chunk_index))");
 const put=(table,key,value)=>{
   const text=JSON.stringify(value), add=sqlite.prepare("INSERT INTO "+table+" VALUES(?,?,?,?)");
   for(let offset=0,idx=0;offset<text.length;offset+=80_000,idx++)add.run("generation-1",key,idx,text.slice(offset,offset+80_000));
 };
 const prepare=query=>{
   let args=[];
   const statement={bind(...values){args=values;return statement},async all(){const results=sqlite.prepare(query).all(...args);if(query.includes("WITH bounded AS"))envelope.push(results);return{results}},async first(){return sqlite.prepare(query).get(...args)??null}};
   return statement;
 };
 mocks.context.mockReturnValue({env:{ABSCISSA_REGISTRY:{prepare}}});
 put("registry_section_chunks_v2","publication",header);
 return{sqlite,put,envelope};
}
const attested=v=>v?.accuracy_gate_sha256===header.accuracy_gate_sha256;
describe("D1 gate SQL UTF-8 and combined envelope, actual SQLite",()=>{
 it("filters a >80KB UTF-8 row in SQL before any payload crosses the boundary",async()=>{
   const f=local();
   try{
     f.put("registry_section_chunks_v2","extension-meta-index",{schema_version:1,extension_count:1,release_count:1});
     f.put("registry_section_chunks_v2","extension-meta:"+item.extension_id,{schema_version:1,extension_id:item.extension_id,catalog:{id:item.extension_id,description:"你".repeat(30_000)},items:[item]});
     await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested,false)).resolves.toEqual({status:"unavailable"});
     expect(f.envelope[0][0].payload_bytes).toBeGreaterThan(80_000);
     expect(f.envelope[0][0].payload).toBeNull();
   }finally{f.sqlite.close();}
 });
 it("shares one compatibility byte budget across legacy inventory and product",async()=>{
   const f=local();
   try{
     f.put("registry_section_chunks_v2","inventory",{publication:header,items:[item],padding:"x".repeat(1_600_000)});
     f.put("registry_product_chunks_v2",item.extension_id,{extension:{id:item.extension_id},scans:[{version:item.version,scan:{...item,id:item.scan_id,analysis_status:"complete",artifact_inventory:{extension_relationship_inventory:{entries:[],resolution:[]}}}}],padding:"y".repeat(1_200_000)});
     await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested,true)).resolves.toEqual({status:"unavailable"});
     expect(f.envelope).toHaveLength(2);
     expect(f.envelope[0][0].payload).not.toBeNull();
     expect(f.envelope[1][0].total_bytes).toBeGreaterThan(1_000_000);
     expect(f.envelope[1].every(row=>row.payload===null)).toBe(true);
   }finally{f.sqlite.close();}
 });
});
