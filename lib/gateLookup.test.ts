import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({ proof:vi.fn(),notice:vi.fn(),begin:vi.fn(),current:vi.fn() }));
vi.mock("@/lib/cloudflareRegistry",()=>({getCloudflareRegistryGateEvidence:mocks.proof,beginCloudflareGateRead:mocks.begin,cloudflareGateGenerationStillCurrent:mocks.current}));
vi.mock("@/lib/admin/reportNotices",()=>({attachGateReportNotice:mocks.notice}));
vi.mock("@/lib/publicationHealth",()=>({hasAccuracyGateAttestation:()=>true}));
import { formatGateResult, isValidGateCheck, lookupGateVerdict, GateLookupUnavailableError } from "./gateLookup";

describe("isValidGateCheck", () => {
  it("accepts a well-formed publisher.name and semver-ish version", () => {
    expect(isValidGateCheck({ extension: "ms-python.python", version: "2026.8.1" })).toBe(true);
  });

  it("rejects an extension id without a publisher segment", () => {
    expect(isValidGateCheck({ extension: "python", version: "1.0.0" })).toBe(false);
  });

  it("rejects an empty version", () => {
    expect(isValidGateCheck({ extension: "ms-python.python", version: "" })).toBe(false);
  });
});

describe("formatGateResult", () => {
  const check = { extension: "publisher.name", version: "1.2.3" };
  const scan = { id:"s1", extension_id:check.extension, version:check.version, registry:"vs-marketplace", artifact_sha256:"a".repeat(64), artifact_identity:{registry:"vs-marketplace"}, analysis_status:"complete", decision:"allow", coverage_percent:100, analysis_coverage:{required_providers_complete:true}, report_notice_availability:"available", gate_relationship_review:{declared:0,scanned:0,required:false} };

  it("does not publish a withdrawn threat label as current while still failing the corrected scan", () => {
    const result = formatGateResult(check, { ...scan, decision: "block", public_outcome: "confirmed_threat",
      severity: "CRITICAL", assessment_current: false,
      report_notice: { state: "corrected", scan_id: scan.id, extension_id: scan.extension_id,
        version: scan.version, artifact_sha256: scan.artifact_sha256 } }, false);
    expect(result).toMatchObject({ verdict: "fail", scan_id: scan.id, public_outcome: null, severity: null });
  });

  it("returns unreviewed, not fail, when no scan exists and fail-on-unreviewed is off", () => {
    const result = formatGateResult(check, null, false);
    expect(result.verdict).toBe("unreviewed");
    expect(result.decision).toBeNull();
  });

  it("returns fail when no scan exists and fail-on-unreviewed is on", () => {
    const result = formatGateResult(check, null, true);
    expect(result.verdict).toBe("fail");
  });

  it("passes an allow decision", () => {
    const result = formatGateResult(check, scan, false);
    expect(result.verdict).toBe("pass");
    expect(result.report).toContain("/extensions/publisher.name/versions/1.2.3/scans/s1");
  });

  it("fails an allowed parent release when a declared child lacks exact evidence", () => {
    const result = formatGateResult(check, {
      ...scan,
      artifact_inventory: {
        extension_relationship_inventory: {
          entries: [{ extension_id: "partner.child", relationship: "extensionDependencies" }],
          resolution: [{ extension_id: "partner.child", relationship: "extensionDependencies", status: "acquisition_failed", resolved_version: null, resolved_artifact_sha256: null }],
        },
      },
    }, false);
    expect(result.verdict).toBe("fail");
    expect(result.relationship_review).toEqual({ declared: 1, scanned: 0, required: true });
    expect(result.reason).toContain("related extensions lack completed");
  });

  it("fails a block decision even when fail-on-unreviewed is off", () => {
    const result = formatGateResult(check, { ...scan, decision:"block" }, false);
    expect(result.verdict).toBe("fail");
  });

  it("fails a review decision", () => {
    const result = formatGateResult(check, { ...scan, decision:"review" }, false);
    expect(result.verdict).toBe("fail");
  });
});

describe("canonical exact gate lookup", () => {
  const check={extension:"Publisher.Name",version:"1.2.3"};
  const item={scan_id:"current-scan",extension_id:"publisher.name",version:check.version,artifact_sha256:"a".repeat(64),
    registry:"vs-marketplace",artifact_identity:{registry:"vs-marketplace",sha256:"a".repeat(64),verified:true,target_platform:"linux-x64"},
    decision:"allow",coverage_percent:100,analysis_coverage:{required_providers_complete:true},
    gate_relationship_review:{declared:0,scanned:0,required:false}};
  const session={generation:"generation-1",allowCompatibilityReads:true,budget:{charge:vi.fn()}};
  beforeEach(()=>{
    vi.clearAllMocks();
    mocks.begin.mockResolvedValue(session);mocks.current.mockResolvedValue(true);
    mocks.proof.mockResolvedValue({status:"found",generation:session.generation,item});
    mocks.notice.mockImplementation(async ({scan})=>({scan:{...scan,report_notice:null,report_notice_availability:"available",assessment_current:true}}));
  });
  it("passes only exact current attested evidence and uses canonical ID, never a legacy db",async()=>{
    const result=await lookupGateVerdict(check,false);
    expect(mocks.proof).toHaveBeenCalledWith(check.extension,check.version,expect.any(Function),true,session);
    expect(result).toMatchObject({verdict:"pass",scan_id:"current-scan",checked:{extension_id:"publisher.name",version:check.version,artifact_sha256:item.artifact_sha256,registry:"vs-marketplace",target_platform:"linux-x64"}});
  });
  it("does not invent a candidate platform from absent metadata",async()=>{
    mocks.proof.mockResolvedValue({status:"found",generation:session.generation,item:{...item,artifact_identity:{registry:"vs-marketplace",sha256:item.artifact_sha256}}});
    const result=await lookupGateVerdict(check,false);
    expect(result.checked).not.toHaveProperty("target_platform");
  });
  it("distinguishes a proven unknown version from a broken attestation/backend",async()=>{
    mocks.proof.mockResolvedValue({status:"missing",generation:session.generation});
    await expect(lookupGateVerdict(check,false)).resolves.toMatchObject({verdict:"unreviewed",scan_id:null});
    await expect(lookupGateVerdict(check,true)).resolves.toMatchObject({verdict:"fail",scan_id:null});
    mocks.proof.mockResolvedValue({status:"unavailable"});
    await expect(lookupGateVerdict(check,false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
    expect(mocks.notice).not.toHaveBeenCalled();
  });
  it("never accepts old or cross-release identity, even if a reader returned it",async()=>{
    mocks.proof.mockResolvedValue({status:"found",generation:session.generation,item:{...item,version:"1.2.2"}});
    await expect(lookupGateVerdict(check,false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
    expect(mocks.notice).not.toHaveBeenCalled();
  });
  it("fails closed on a corrected/withdrawn/unavailable/mismatched notice",async()=>{
    for(const extra of [
      {report_notice:{scan_id:item.scan_id,extension_id:item.extension_id,version:item.version,artifact_sha256:item.artifact_sha256,state:"corrected"},report_notice_availability:"available",assessment_current:false},
      {report_notice_availability:"unavailable"},
      {report_notice:{scan_id:"wrong",extension_id:item.extension_id,version:item.version,artifact_sha256:item.artifact_sha256,state:"resolved"},report_notice_availability:"available"},
    ]){
      mocks.notice.mockImplementation(async ({scan})=>({scan:{...scan,...extra}}));
      await expect(lookupGateVerdict(check,false)).resolves.toMatchObject({verdict:"fail",scan_id:item.scan_id});
    }
  });
  it("bulk disables compatibility and fails without explicit compact relationship clearance",async()=>{
    const bulkSession={...session,allowCompatibilityReads:false};mocks.begin.mockResolvedValue(bulkSession);
    mocks.proof.mockResolvedValue({status:"found",generation:session.generation,item:{...item,gate_relationship_review:undefined}});
    await expect(lookupGateVerdict(check,false,{allowCompatibilityReads:false})).resolves.toMatchObject({verdict:"fail"});
    expect(mocks.proof).toHaveBeenCalledWith(check.extension,check.version,expect.any(Function),false,bulkSession);
  });
  it("rechecks the pinned generation after the current notice lookup",async()=>{
    mocks.notice.mockImplementation(async ({scan})=>{
      mocks.current.mockResolvedValue(false);
      return {scan:{...scan,report_notice_availability:"available",assessment_current:true}};
    });
    await expect(lookupGateVerdict(check,false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
    expect(mocks.current).toHaveBeenCalledWith(session);
    expect(mocks.current.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.notice.mock.invocationCallOrder[0]);
  });
  it("rejects a mixed generation proof even from an otherwise allowed row",async()=>{
    mocks.proof.mockResolvedValue({status:"found",generation:"other-generation",item});
    await expect(lookupGateVerdict(check,false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
    expect(mocks.notice).not.toHaveBeenCalled();
  });
  it("rejects missing relation clearance and negative identity/provider evidence",async()=>{
    for(const change of [
      {gate_relationship_review:undefined},
      {gate_relationship_review:{declared:2,scanned:1,required:true}},
      {gate_relationship_review:{declared:1,scanned:1,required:true}},
      {gate_relationship_review:{declared:1,scanned:1,required:false}},
      {artifact_identity:{...item.artifact_identity,verified:false}},
      {artifact_identity:{...item.artifact_identity,sha256:"b".repeat(64)}},
      {artifact_identity:{...item.artifact_identity,signature:{metadata_matches_artifact:false}}},
      {required_providers_complete:false},
      {coverage_percent:99},
    ]){
      mocks.proof.mockResolvedValue({status:"found",generation:session.generation,item:{...item,...change}});
      await expect(lookupGateVerdict(check,false)).resolves.toMatchObject({verdict:"fail"});
    }
  });
});
