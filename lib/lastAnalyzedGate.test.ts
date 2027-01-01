import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ proof: vi.fn(), history: vi.fn(), current: vi.fn(), begin: vi.fn() }));
vi.mock("@/lib/cloudflareRegistry", () => ({ getCloudflareRegistryGateEvidence: mocks.proof,
  beginCloudflareGateRead: mocks.begin, cloudflareGateGenerationStillCurrent: mocks.current }));
vi.mock("@/lib/lastAnalyzed", () => ({ lookupLastAnalyzed: mocks.history }));
vi.mock("@/lib/admin/reportNotices", () => ({ attachGateReportNotice: vi.fn() }));
vi.mock("@/lib/publicationHealth", () => ({ hasAccuracyGateAttestation: () => true }));
import { GateLookupUnavailableError, lookupGateVerdict } from "./gateLookup";

const check = { extension: "publisher.tool", version: "2" };
const session = { generation: "g", allowCompatibilityReads: false, budget: { charge: vi.fn() } };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.begin.mockResolvedValue(session);
  mocks.proof.mockResolvedValue({ status: "missing", generation: "g" });
  mocks.current.mockResolvedValue(true);
});

it("preserves exact miss and strict policy with or without historical context", async () => {
  const historical = { version: "1", scan_id: "s", decision: "allow", applies_to_requested_version: false };
  mocks.history.mockResolvedValue(historical);
  for (const strict of [false, true]) {
    await expect(lookupGateVerdict(check, strict, { allowCompatibilityReads: false })).resolves.toMatchObject({
      verdict: strict ? "fail" : "unreviewed", decision: null, report: null, last_analyzed: historical, last_analyzed_status: "available",
    });
  }
  expect(mocks.history).toHaveBeenCalledWith(check.extension, check.version, session);
  mocks.history.mockResolvedValue(null);
  await expect(lookupGateVerdict(check, false)).resolves.toMatchObject({ last_analyzed: null, last_analyzed_status: "available" });
  mocks.history.mockRejectedValue(new Error("history unavailable"));
  await expect(lookupGateVerdict(check, true)).resolves.toMatchObject({ verdict: "fail", last_analyzed: null, last_analyzed_status: "unavailable" });
});

it("rejects a generation switch even if history succeeded or failed", async () => {
  mocks.current.mockResolvedValue(false);
  mocks.history.mockRejectedValue(new Error("history unavailable"));
  await expect(lookupGateVerdict(check, false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
  mocks.history.mockResolvedValue(null);
  await expect(lookupGateVerdict(check, false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
});

it("does not read history when the exact proof is unavailable", async () => {
  mocks.proof.mockResolvedValue({ status: "unavailable" });
  await expect(lookupGateVerdict(check, false)).rejects.toBeInstanceOf(GateLookupUnavailableError);
  expect(mocks.history).not.toHaveBeenCalled();
});
