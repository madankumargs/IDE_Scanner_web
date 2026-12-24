import { describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({context:vi.fn()}));
vi.mock("@opennextjs/cloudflare",()=>({getCloudflareContext:mocks.context}));
vi.mock("next/cache",()=>({unstable_cache:(fn: (...args: never[])=>unknown)=>fn}));
import { getCloudflareRegistryGateEvidence } from "@/lib/cloudflareRegistry";
import { buildExtensionMetadataSections, parseExtensionMetadata } from "@/lib/publicRegistryExtensionMetadata.mjs";

const header={release_id:"rel",policy_version:"p",ruleset_version:"r",score_schema_version:"s",scanner_build:"1".repeat(40),
 accuracy_gate_corpus_id:"corpus",accuracy_gate_corpus_version:"v1",accuracy_gate_sha256:"a".repeat(64)};
const headerRow={active_publication_id:"generation-1",attestation_chunk_index:0,attestation_payload:JSON.stringify(header),
 metadata_chunk_index:0,metadata_payload:JSON.stringify({schema_version:1,extension_count:1,release_count:1})};
const item={scan_id:"current",extension_id:"publisher.name",version:"1.2.3",artifact_sha256:"b".repeat(64),
 decision:"allow",coverage_percent:100,required_providers_complete:true,analysis_coverage:{required_providers_complete:true},
 registry:"vs-marketplace",artifact_identity:{registry:"vs-marketplace",sha256:"b".repeat(64)}};
const fullScan={...item,id:item.scan_id,analysis_status:"complete",artifact_identity:{...item.artifact_identity,target_platform:"linux-x64"},
 artifact_inventory:{extension_relationship_inventory:{entries:[{extension_id:"other.child",relationship:"extension_dependency"}],
 resolution:[{extension_id:"other.child",relationship:"extension_dependency",status:"scanned",resolved_version:"2.0.0",resolved_artifact_sha256:"c".repeat(64)}]}}};
const review={declared:1,scanned:1,required:false};
const metadata=(items: Record<string,unknown>[])=>({schema_version:1,extension_id:item.extension_id,catalog:null,items});
const chunk=(payload: unknown)=>[{chunk_index:0,payload:JSON.stringify(payload)}];
const product=(scan: Record<string,unknown>)=>({extension:{id:item.extension_id},scans:[{version:item.version,scan}]});
const attested=(value: Record<string,unknown>|null)=>value?.accuracy_gate_sha256===header.accuracy_gate_sha256;
function db({
  active=[headerRow] as Record<string,unknown>[], shard=chunk(metadata([{...item,gate_relationship_review:review}])),
  legacy=chunk({publication:header,items:[item]}), full=chunk(product(fullScan)),pointer="generation-1",
}: {active?:Record<string,unknown>[];shard?:Record<string,unknown>[];legacy?:Record<string,unknown>[];full?:Record<string,unknown>[];pointer?:string}={}){
  const prepare=vi.fn((query:string)=>({
    all:async()=>({results:active}),
    first:async()=>({id:pointer}),
    bind:(...args:string[])=>({
      all:async()=>{
        expect(args[0]).toBe("generation-1");
        if(query.includes("registry_product_chunks_v2")) {
          expect(query).toContain("LIMIT 33");expect(query).toContain("length(CAST(payload AS BLOB))");
          expect(args[1]).toBe(item.extension_id);return {results:full};
        }
        if(args[1]==="inventory") {expect(query).toContain("LIMIT 33");return {results:legacy};}
        expect(args[1]).toBe("extension-meta:"+item.extension_id);return {results:shard};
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
    await expect(getCloudflareRegistryGateEvidence(item.extension_id,"9.9.9",attested)).resolves.toEqual({status:"missing"});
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
      expect(proof.status).toBe("found");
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
  it("projects exact compact relationship evidence without raw child data and rejects malformed projections",()=>{
    const sections=buildExtensionMetadataSections({products:{[item.extension_id]:product(fullScan)},inventory:{items:[item]},catalog:[]});
    const shard=sections[1][1] as {items:Array<Record<string,unknown>>};
    expect(shard.items[0]).toMatchObject({gate_relationship_review:review,artifact_identity:{target_platform:"linux-x64"}});
    expect(JSON.stringify(shard)).not.toContain("other.child");
    expect(parseExtensionMetadata(shard,item.extension_id)).toMatchObject({items:[{gate_relationship_review:review}]});
    expect(parseExtensionMetadata(metadata([{...item,gate_relationship_review:{declared:1,scanned:0,required:false}}]),item.extension_id)).toBeNull();
  });
});
