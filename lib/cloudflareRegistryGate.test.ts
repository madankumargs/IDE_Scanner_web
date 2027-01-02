import { describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({context:vi.fn()}));
vi.mock("@opennextjs/cloudflare",()=>({getCloudflareContext:mocks.context}));
vi.mock("next/cache",()=>({unstable_cache:(fn: (...args: never[])=>unknown)=>fn}));
import { beginCloudflareGateRead, cloudflareGateGenerationStillCurrent, getCloudflareRegistryGateEvidence } from "@/lib/cloudflareRegistry";
import { GateReadBudget } from "@/lib/gateReadBudget";
import { projectGateRelationshipReview } from "@/lib/gateRelationshipReview.mjs";
import { buildExtensionMetadataSections, parseExtensionMetadata, projectLegacyExtensionMetadata } from "@/lib/publicRegistryExtensionMetadata.mjs";

const header={release_id:"rel",policy_version:"p",ruleset_version:"r",score_schema_version:"s",scanner_build:"1".repeat(40),
 accuracy_gate_corpus_id:"corpus",accuracy_gate_corpus_version:"v1",accuracy_gate_sha256:"a".repeat(64)};
const headerRow={active_publication_id:"generation-1",attestation_chunk_index:0,attestation_payload:JSON.stringify(header),
 metadata_chunk_index:0,metadata_payload:JSON.stringify({schema_version:1,extension_count:1,release_count:1})};
const item={scan_id:"current",extension_id:"publisher.name",version:"1.2.3",artifact_sha256:"b".repeat(64),
 decision:"allow",coverage_percent:100,required_providers_complete:true,analysis_coverage:{required_providers_complete:true},
 registry:"vs-marketplace",artifact_identity:{registry:"vs-marketplace",sha256:"b".repeat(64)}};
const fullScan={...item,id:item.scan_id,analysis_status:"complete",artifact_identity:{...item.artifact_identity,target_platform:"linux-x64"},
 artifact_inventory:{extension_relationship_inventory:{entries:[{extension_id:"other.child",relationship:"extension_dependency"}],
 resolution:[{extension_id:"other.child",relationship:"extension_dependency",status:"scanned",resolved_extension_id:"Other.Child",resolved_version:"2.0.0",resolved_artifact_sha256:"c".repeat(64)}]}}};
const review={declared:1,scanned:1,required:true};
const metadata=(items: Record<string,unknown>[])=>({schema_version:1,extension_id:item.extension_id,catalog:null,items});
const chunk=(payload: unknown)=>[{chunk_index:0,payload:JSON.stringify(payload)}];
const product=(scan: Record<string,unknown>)=>({extension:{id:item.extension_id},scans:[{version:item.version,scan}]});
const attested=(value: Record<string,unknown>|null)=>value?.accuracy_gate_sha256===header.accuracy_gate_sha256;
function db({
  active=[headerRow] as Record<string,unknown>[], shard=chunk(metadata([{...item,gate_relationship_review:review}])),
  legacy=chunk({publication:header,items:[item]}), full=chunk(product(fullScan)),pointer="generation-1",dynamic=false,
}: {active?:Record<string,unknown>[];shard?:Record<string,unknown>[];legacy?:Record<string,unknown>[];full?:Record<string,unknown>[];pointer?:string;dynamic?:boolean}={}){
  const prepare=vi.fn((query:string)=>({
    all:async()=>({results:active}),
    first:async()=>({id:pointer}),
    bind:(...args:unknown[])=>({
      all:async()=>{
        expect(args[0]).toBe("generation-1");
        expect(args[5]).toBe("generation-1");expect(args[6]).toBe(args[1]);
        expect(query).toContain("length(CAST(payload AS BLOB))");expect(query).toContain("SUM(payload_bytes)");
        let selected:Record<string,unknown>[];
        if(query.includes("registry_product_chunks_v2")) {
          expect(query).toContain("LIMIT 33");
          expect(args[1]).toBe(item.extension_id);selected=full;
        } else if(args[1]==="inventory") {
          expect(query).toContain("LIMIT 33");selected=legacy;
        } else {
          expect(query).toContain("LIMIT 3");
          if(dynamic){
            const id=String(args[1]).slice("extension-meta:".length);
            selected=chunk({schema_version:1,extension_id:id,catalog:{id,description:"x".repeat(40_000)},
              items:[{...item,extension_id:id,scan_id:id,gate_relationship_review:review}]});
          }else{
            expect(args[1]).toBe("extension-meta:"+item.extension_id);selected=shard;
          }
        }
        // Emulate SQL's bounded CTE envelope and byte gate: no payload is
        // returned when total/count/per-row bytes exceed the reservation.
        const maxChunks=Number(args[2]),maxBytes=Number(args[3]),rowCap=Number(args[4]);
        const bounded=selected.slice(0,maxChunks+1);
        const sizes=bounded.map(row=>new TextEncoder().encode(String(row.payload||"")).length);
        const total=sizes.reduce((sum,n)=>sum+n,0);
        return {results:bounded.map((row,index)=>({...row,payload_bytes:sizes[index],chunk_count:bounded.length,total_bytes:total,
          payload:bounded.length<=maxChunks&&total<=maxBytes&&sizes[index]<=rowCap?row.payload:null}))};
      },
    }),
  }));
  mocks.context.mockReturnValue({env:{ABSCISSA_REGISTRY:{prepare}}});return prepare;
}
describe("current gate generation proof",()=>{
  it("uses only bounded indexed exact metadata; does not fetch product for existing projection",async()=>{
    const prepare=db();
    await expect(getCloudflareRegistryGateEvidence("Publisher.Name",item.version,attested)).resolves.toMatchObject({status:"found",item:{scan_id:item.scan_id,gate_relationship_review:review}});
    expect(prepare.mock.calls.some(([q])=>q.includes("registry_product_chunks_v2"))).toBe(false);
    expect(prepare.mock.calls.some(([q])=>q.includes("extension_id=?")&&q.includes("registry_product_chunks"))).toBe(false);
  });
  it("proves an unknown exact version without legacy fallback; pointer race fails closed",async()=>{
    db();
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,"9.9.9",attested)).resolves.toEqual({status:"missing",generation:"generation-1"});
    db({pointer:"newer-generation"});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
  });
  it("rejects absent, invalid, unavailable or ambiguous generation",async()=>{
    db({active:[]});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
    db({active:[{...headerRow,attestation_payload:"{}"}]});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
    db({shard:chunk(metadata([item,{...item,scan_id:"same-version-other-artifact"}]))});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
    db({active:[{...headerRow,metadata_chunk_index:null,metadata_payload:null}],legacy:chunk({publication:header,items:"malformed"})});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
    mocks.context.mockReturnValue({env:{}});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toEqual({status:"unavailable"});
  });
  it("bounded compatibility reads the same active legacy v2 inventory/product and exact relationship evidence",async()=>{
    db({active:[{...headerRow,metadata_chunk_index:null,metadata_payload:null}]});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested)).resolves.toMatchObject({status:"found",item:{scan_id:item.scan_id,gate_relationship_review:review,artifact_identity:{target_platform:"linux-x64"}}});
  });
  it("missing projection can only be derived from exact current product; mismatch, unconfirmed provider, or oversized product supplies no clearance",async()=>{
    const old=chunk(metadata([item]));
    for(const full of [
      chunk(product({...fullScan,id:"different"})),
      chunk(product({...fullScan,artifact_sha256:"d".repeat(64)})),
      chunk(product({...fullScan,decision:"review"})),
      chunk(product({...fullScan,required_providers_complete:false,analysis_coverage:{required_providers_complete:false}})),
      Array.from({length:33},(_,chunk_index)=>({chunk_index,payload:"x"})),
    ]){
      db({shard:old,full});
      const proof=await getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested);
      expect(["found","unavailable"]).toContain(proof.status);
      expect(proof).not.toHaveProperty("item.gate_relationship_review");
    }
  });
  it("does not accept contradictory explicit platform in full product compatibility",async()=>{
    db({shard:chunk(metadata([{...item,artifact_identity:{...item.artifact_identity,target_platform:"win32-x64"}}]))});
    const proof=await getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested);
    expect(proof).not.toHaveProperty("item.gate_relationship_review");
  });
  it("bulk compact-only proof never reads unbounded legacy products/inventory",async()=>{
    const prepare=db({shard:chunk(metadata([item]))});
    const proof=await getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested,false);
    expect(proof.status).toBe("found");
    expect(proof).not.toHaveProperty("item.gate_relationship_review");
    expect(prepare.mock.calls.some(([q])=>q.includes("registry_product_chunks_v2"))).toBe(false);
    const legacyPrepare=db({active:[{...headerRow,metadata_chunk_index:null,metadata_payload:null}]});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested,false)).resolves.toEqual({status:"unavailable"});
    expect(legacyPrepare).toHaveBeenCalledTimes(1);
  });
  it("strict byte envelope rejects a UTF-8 shard below character cap but above byte cap",async()=>{
    const oversized=chunk({...metadata([item]),catalog:{id:item.extension_id,description:"你".repeat(30_000)}});
    expect(String(oversized[0].payload).length).toBeLessThan(80_000);
    expect(new TextEncoder().encode(String(oversized[0].payload)).length).toBeGreaterThan(80_000);
    db({shard:oversized});
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,item.version,attested,false)).resolves.toEqual({status:"unavailable"});
  });
  it("shares byte and query reservations across a pinned 200-case compact batch",async()=>{
    const prepare=db({dynamic:true});
    const session=await beginCloudflareGateRead(attested,false,true);expect(session).not.toBeNull();
    if(!session)throw Error("fixture session missing");
    const outcomes=[];
    for(let i=0;i<200;i++){
      outcomes.push(await getCloudflareRegistryGateEvidence("publisher.extension"+i,item.version,attested,false,session));
    }
    expect(outcomes.some(result=>result.status==="found")).toBe(true);
    expect(outcomes.some(result=>result.status==="unavailable")).toBe(true);
    expect(prepare.mock.calls.length).toBeLessThan(202);
    const tiny=await beginCloudflareGateRead(attested,false,false,new GateReadBudget({bytes:300_000,rows:20,queries:2}));
    if(!tiny)throw Error("fixture session missing");
    expect((await getCloudflareRegistryGateEvidence("publisher.extension0",item.version,attested,false,tiny)).status).toBe("found");
    expect((await getCloudflareRegistryGateEvidence("publisher.extension1",item.version,attested,false,tiny)).status).toBe("unavailable");
    expect(await cloudflareGateGenerationStillCurrent(tiny)).toBe(false);
  });
  it("rejects missing or mismatched resolved child identity rather than accepting scanned status",()=>{
    const relations=fullScan.artifact_inventory.extension_relationship_inventory;
    const resolution=relations.resolution[0];
    for(const resolved_extension_id of [undefined,"unrelated.child"]){
      const scan={...fullScan,artifact_inventory:{extension_relationship_inventory:{...relations,resolution:[{...resolution,resolved_extension_id}]}}};
      expect(projectGateRelationshipReview(scan)).toEqual({declared:1,scanned:0,required:true});
    }
    expect(projectGateRelationshipReview(fullScan)).toEqual(review);
    // Even an exact acquisition of the declared child is not an attested
    // completed/allowed analysis, so separate child review remains required.
  });
  it("rejects ambiguous duplicate/mismatched product tuples and preserves inventory negative evidence",()=>{
    const snapshot=(inv:Record<string,unknown>,scan:Record<string,unknown>)=>({products:{[item.extension_id]:product(scan)},inventory:{items:[inv]},catalog:[]});
    expect(()=>buildExtensionMetadataSections(snapshot(item,{...fullScan,decision:"block"}))).toThrow(/decisions disagree/);
    expect(()=>buildExtensionMetadataSections(snapshot(item,{...fullScan,artifact_sha256:"d".repeat(64)}))).toThrow(/identity disagree/);
    const duplicated=snapshot(item,fullScan);
    duplicated.products[item.extension_id].scans.push({version:item.version,scan:fullScan});
    expect(()=>buildExtensionMetadataSections(duplicated)).toThrow(/duplicate/);
    const negative=buildExtensionMetadataSections(snapshot({...item,artifact_identity:{...item.artifact_identity,verified:false},
      required_providers_complete:false},fullScan))[1][1];
    expect(negative).toMatchObject({items:[{artifact_identity:{verified:false},required_providers_complete:false}]});
    expect(negative).not.toHaveProperty("items.0.gate_relationship_review");
  });
  it("preserves raw inventory analyzer failures against a conflicting complete Allow product",()=>{
    const noChildren={...fullScan,artifact_inventory:{extension_relationship_inventory:{entries:[],resolution:[]}}};
    const variants=[
      {analysis_coverage:{...item.analysis_coverage,status:"incomplete"}},
      {analysis_coverage:{...item.analysis_coverage,providers:{required:{status:"failed"}}}},
      {provider_coverage:{required:{status:"complete",error_count:1}}},
      {analysis_coverage:{...item.analysis_coverage,required_providers:["ast","semgrep"],completed_required_providers:["ast"]}},
      {analysis_coverage:{...item.analysis_coverage,required_providers:["ast"],providers:{ast:{status:"not_run"}}}},
      {analysis_status:"failed"},
    ];
    for(const change of variants){
      const inventory={...item,...change};
      const snapshot={products:{[item.extension_id]:product(noChildren)},inventory:{items:[inventory]},catalog:[]};
      const projected=buildExtensionMetadataSections(snapshot)[1][1];
      expect(projected).toMatchObject({items:[{required_providers_complete:false,analysis_coverage:{required_providers_complete:false}}]});
      expect(projected).not.toHaveProperty("items.0.gate_relationship_review");
      expect(projectLegacyExtensionMetadata(null,{items:[inventory]},item.extension_id)).toMatchObject({items:[{required_providers_complete:false}]});
      const parsed=parseExtensionMetadata(metadata([{...inventory,gate_relationship_review:{declared:0,scanned:0,required:false}}]),item.extension_id);
      expect(parsed).toMatchObject({items:[{required_providers_complete:false}]});
      expect(parsed).not.toHaveProperty("items.0.gate_relationship_review");
    }
    const absent={...item,required_providers_complete:undefined,analysis_coverage:{}};
    const unconfirmed=buildExtensionMetadataSections({products:{[item.extension_id]:product(noChildren)},inventory:{items:[absent]},catalog:[]})[1][1];
    expect(unconfirmed).not.toHaveProperty("items.0.gate_relationship_review");
    const confirmed=buildExtensionMetadataSections({products:{[item.extension_id]:product(noChildren)},inventory:{items:[item]},catalog:[]})[1][1];
    expect(confirmed).toMatchObject({items:[{gate_relationship_review:{declared:0,scanned:0,required:false}}]});
  });
  it("withholds clearance for explicit integrity mismatches in inventory or product evidence",()=>{
    const noChildren={...fullScan,artifact_inventory:{extension_relationship_inventory:{entries:[],resolution:[]}}};
    const negatives=[{registry_integrity_mismatch:true},{signature:{package_integrity:{metadata_mismatch:true}}}];
    for(const negative of negatives)for(const location of ["inventory","product"])for(const level of ["root","identity"]){
      const change=(row:Record<string,unknown>)=>level==="root"?{...row,...negative}
        :{...row,artifact_identity:{...(row.artifact_identity as Record<string,unknown>),...negative}};
      const inventory=location==="inventory"?change(item):item;
      const scan=location==="product"?change(noChildren):noChildren;
      const projected=buildExtensionMetadataSections({products:{[item.extension_id]:product(scan)},inventory:{items:[inventory]},catalog:[]})[1][1];
      expect(projected).not.toHaveProperty("items.0.gate_relationship_review");
    }
  });
  it("projects exact compact relationship evidence without raw child data and rejects malformed projections",()=>{
    const sections=buildExtensionMetadataSections({products:{[item.extension_id]:product(fullScan)},inventory:{items:[item]},catalog:[]});
    const shard=sections[1][1];
    if(!shard||typeof shard!=="object"||!("items" in shard)||!Array.isArray(shard.items))throw Error("fixture missing metadata shard");
    expect(shard.items[0]).toMatchObject({gate_relationship_review:review,artifact_identity:{target_platform:"linux-x64"}});
    expect(JSON.stringify(shard)).not.toContain("other.child");
    expect(parseExtensionMetadata(shard,item.extension_id)).toMatchObject({items:[{gate_relationship_review:review}]});
    expect(parseExtensionMetadata(metadata([{...item,gate_relationship_review:{declared:1,scanned:0,required:false}}]),item.extension_id)).toBeNull();
  });
});
