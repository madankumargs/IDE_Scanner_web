import { attachGateReportNotice } from "@/lib/admin/reportNotices";
import { lookupLastAnalyzed, type LastAnalyzed } from "@/lib/lastAnalyzed";
import { beginCloudflareGateRead, cloudflareGateGenerationStillCurrent, getCloudflareRegistryGateEvidence, type CloudflareGateReadSession } from "@/lib/cloudflareRegistry";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";
import { gateTargetPlatform, parseGateRelationshipReview, projectGateRelationshipReview } from "@/lib/gateRelationshipReview.mjs";
import { reportVerdict } from "@/lib/reportVerdict";
import { hasNegativeArtifactIdentity } from "@/lib/publicReportEvidence.mjs";

export type GateCheck = { extension: string; version: string };

export type GateResult = {
  extension: string;
  version: string;
  verdict: "pass" | "fail" | "unreviewed";
  decision: string | null;
  severity: unknown;
  public_outcome: unknown;
  coverage_percent: number;
  reason: string;
  report: string | null;
  scan_id: unknown;
  last_analyzed?: LastAnalyzed | null;
  last_analyzed_status?: "available" | "unavailable" | "not_requested";
  checked: Record<string, unknown>;
  relationship_review: {
    declared: number;
    scanned: number;
    required: boolean;
  };
};

type ScanRow = Record<string, unknown> | null | undefined;

const EXTENSION_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const VERSION_PATTERN = /^[\w.+-]{1,64}$/;

export function isValidGateCheck(check: GateCheck): boolean {
  return check.extension.length <= 256 && EXTENSION_PATTERN.test(check.extension) && VERSION_PATTERN.test(check.version);
}

/** Pure result shaping, kept separate from the DB fetch so it can be unit tested directly. */
export function formatGateResult(check: GateCheck, scan: ScanRow, failOnUnreviewed: boolean): GateResult {
  const { extension, version } = check;
  if (!scan) {
    return {
      extension,
      version,
      verdict: failOnUnreviewed ? "fail" : "unreviewed",
      decision: null,
      severity: null,
      public_outcome: null,
      coverage_percent: 0,
      reason: "No completed public analysis exists for this exact release. This is not an approval.",
      report: null,
      scan_id: null,
      checked: { extension, version },
      relationship_review: { declared: 0, scanned: 0, required: false },
    };
  }
  const evaluated = reportVerdict(scan, extension, version, scan.registry);
  const decision = evaluated.decision;
  const review = scan.artifact_inventory != null ? projectGateRelationshipReview(scan) : parseGateRelationshipReview(scan.gate_relationship_review);
  const relationshipReview = review || { declared: 0, scanned: 0, required: true };
  const requiresRelationshipReview = relationshipReview.required;
  const notice=objectValue(scan.report_notice);
  const noticePresent=scan.report_notice != null;
  const noticeMatches = !noticePresent || (notice.scan_id === scan.id &&
    String(notice.extension_id || "").toLowerCase() === extension.toLowerCase() &&
    notice.version === version && notice.artifact_sha256 === scan.artifact_sha256);
  const noticeBlocks=scan.report_notice_availability!=="available"||scan.assessment_current===false||
    !noticeMatches||(noticePresent&&notice.state!=="resolved");
  const verdict = decision === "allow" && !requiresRelationshipReview && !noticeBlocks ? "pass" : "fail";
  const identity=objectValue(scan.artifact_identity);
  const registry=identity.registry ?? scan.registry;
  const platform=gateTargetPlatform(identity.target_platform);
  return {
    extension,
    version,
    verdict,
    decision,
    severity: typeof scan.severity === "string" && scan.severity.length<=64 ? scan.severity : null,
    public_outcome: typeof scan.public_outcome === "string" && scan.public_outcome.length<=64 ? scan.public_outcome : null,
    coverage_percent: Number(scan.coverage_percent || 0),
    reason: noticeBlocks ? "The assessment has an active report notice or its current notice status could not be verified. Human review is required."
      : decision !== "allow" ? evaluated.reason
      : !review ? "Related-extension evidence could not be verified. Human review is required."
      : requiresRelationshipReview
      ? "The parent release is allowed, but declared related extensions lack completed current exact-release policy evidence. Acquisition alone is not approval; separately review each related release."
      : "Current attested public analysis allows this exact release.",
    report: `/extensions/${encodeURIComponent(extension)}/versions/${encodeURIComponent(version)}/scans/${encodeURIComponent(String(scan.id))}`,
    scan_id: scan.id,
    checked: { extension_id: scan.extension_id, version: scan.version,
      ...(typeof scan.scanned_at === "string" && scan.scanned_at.length<=64 ? {scanned_at:scan.scanned_at} : {}),
      artifact_sha256: scan.artifact_sha256,
      ...(registry === "vs-marketplace" || registry === "openvsx" ? { registry } : {}),
      ...(platform ? { target_platform: platform } : {}),
    },
    relationship_review: relationshipReview,
  };
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export class GateLookupUnavailableError extends Error {
  constructor() { super("Current public analysis is unavailable."); }
}

export type GateLookupSession = CloudflareGateReadSession;
export async function beginGateLookupSession(allowCompatibilityReads = true, bulk=false): Promise<GateLookupSession> {
  const session=await beginCloudflareGateRead(hasAccuracyGateAttestation,allowCompatibilityReads,bulk);
  if(!session)throw new GateLookupUnavailableError();
  return session;
}
export async function assertGateLookupSessionCurrent(session:GateLookupSession):Promise<void> {
  if(!await cloudflareGateGenerationStillCurrent(session))throw new GateLookupUnavailableError();
}

/** Every lookup is bound to one attested generation, and a standalone verdict
 * rechecks its pointer after current notice status has been resolved. Bulk
 * callers recheck once after the entire pinned batch, before any response. */
export async function lookupGateVerdict(check: GateCheck, failOnUnreviewed: boolean,
  options: { allowCompatibilityReads?: boolean; session?: GateLookupSession } = {},
): Promise<GateResult> {
  if (!isValidGateCheck(check)) throw new Error("Invalid gate check.");
  const ownsSession=!options.session;
  const session=options.session||await beginGateLookupSession(options.allowCompatibilityReads!==false);
  if(options.allowCompatibilityReads===false&&session.allowCompatibilityReads)throw new GateLookupUnavailableError();
  const proof = await getCloudflareRegistryGateEvidence(check.extension, check.version, hasAccuracyGateAttestation, session.allowCompatibilityReads, session);
  if (proof.status === "unavailable" || proof.generation !== session.generation) throw new GateLookupUnavailableError();
  if (proof.status === "missing") {
    let result: GateResult;
    try {
      result = { ...formatGateResult(check, null, failOnUnreviewed),
        last_analyzed: await lookupLastAnalyzed(check.extension, check.version, session), last_analyzed_status: "available" };
    } catch {
      result = { ...formatGateResult(check, null, failOnUnreviewed), last_analyzed: null, last_analyzed_status: "unavailable" };
    }
    if(ownsSession)await assertGateLookupSessionCurrent(session);
    return result;
  }
  const item = proof.item;
  const storedCoverage = objectValue(item.analysis_coverage);
  const requiredComplete = storedCoverage.required_providers_complete === false || item.required_providers_complete === false
    ? false : storedCoverage.required_providers_complete ?? item.required_providers_complete;
  const scan = {
    id: item.scan_id, extension_id: item.extension_id, version: item.version,
    artifact_sha256: item.artifact_sha256,
    artifact_identity: hasNegativeArtifactIdentity(item) ? { ...objectValue(item.artifact_identity), verified: false } : item.artifact_identity,
    registry: item.registry, analysis_status: "complete", decision: item.decision,
    public_outcome: item.public_outcome, severity: item.severity, coverage_percent: item.coverage_percent,
    scanned_at: item.scanned_at, gate_relationship_review: item.gate_relationship_review,
    analysis_coverage: { ...storedCoverage, required_providers_complete: requiredComplete },
  };
  if (typeof scan.id !== "string" || !scan.id || scan.id.length>128 || String(scan.extension_id).toLowerCase() !== check.extension.toLowerCase() ||
    scan.version !== check.version || !/^[a-f0-9]{64}$/i.test(String(scan.artifact_sha256 || ""))) throw new GateLookupUnavailableError();
  try{session.budget.charge(1024,1);}catch{throw new GateLookupUnavailableError();}
  const product = await attachGateReportNotice({ scan });
  if (!product?.scan || typeof product.scan !== "object" || Array.isArray(product.scan)) throw new GateLookupUnavailableError();
  if(ownsSession)await assertGateLookupSessionCurrent(session);
  return { ...formatGateResult(check, product.scan as ScanRow, failOnUnreviewed), last_analyzed: null, last_analyzed_status: "not_requested" };
}
