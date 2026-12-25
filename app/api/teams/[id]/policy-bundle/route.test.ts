import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: vi.fn(),
  role: vi.fn(),
  from: vi.fn(),
  workspace: vi.fn(),
  privateDb: vi.fn(),
  readReport: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ authenticated: mocks.authenticated }));
vi.mock("@/lib/teams", () => ({ requireTeamRole: mocks.role }));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => ({ from: mocks.from }) }));
vi.mock("@/lib/cloudflareWorkspace", () => ({ getWorkspaceState: mocks.workspace }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: mocks.privateDb }));
vi.mock("@/lib/cloudflareGenerationReportReader", () => ({ readGenerationReportJson: mocks.readReport }));

import { GET } from "./route";

const context = { params: Promise.resolve({ id: "team-1" }) };

describe("enterprise policy bundle API", () => {
  beforeEach(() => {
    mocks.authenticated.mockReset().mockResolvedValue({
      user: { id: "analyst-1" },
      provider: "supabase",
    });
    mocks.role.mockReset().mockResolvedValue("analyst");
    mocks.from.mockReset();
  });

  it("exports only complete exact releases and queries the deployed scan schema", async () => {
    const decisions = [{
      id: "decision-1",
      scan_id: "scan-1",
      extension_id: "publisher.extension",
      version: "1.2.3",
      decision: "allow",
      rationale: "Approved by the platform team.",
      updated_at: "2026-09-17T00:00:00.000Z",
    }];
    const scans = [{
      id: "scan-1",
      extension_id: "publisher.extension",
      version: "1.2.3",
      artifact_sha256: "a".repeat(64),
      scanner_build: "build-1",
      policy_version: "policy-1",
      score_schema_version: "2",
      analysis_status: "complete",
      coverage_percent: 100,
      risk_score: 12,
      malware_score: 0,
      public_outcome: "clear",
      capabilities: { capabilities: ["agent_shell"] },
      capability_assessment: { matched: ["agent_shell"] },
    }];
    mocks.from.mockImplementation((table: string) => {
      if (table === "team_decisions") {
        return {
          select: (columns: string) => ({
            eq: () => ({
              order: () => ({
                range: () => Promise.resolve({ data: decisions, error: null }),
              }),
            }),
            columns,
          }),
        };
      }
      return {
        select: (columns: string) => {
          expect(columns).not.toContain("trust_tier");
          return { in: () => Promise.resolve({ data: scans, error: null }) };
        },
      };
    });

    const response = await GET(new Request("http://localhost"), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.default_action).toBe("deny");
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      extension_id: "publisher.extension",
      version: "1.2.3",
      artifact_sha256: "a".repeat(64),
    });
    expect(body.entries[0].capability_contract.requires_explicit_review).toBe(true);
  });
});

const fixtureId = "fixture.extension";
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const decision = (id: string, version: string, value = "allow") => ({
  id: "decision-" + id, scan_id: id, extension_id: fixtureId, version, decision: value,
  updated_at: "2026-12-24T00:00:00.000Z",
});
const scan = (id: string, version: string, artifact_sha256 = digestA, analysis_status = "complete") => ({
  id, extension_id: fixtureId, version, artifact_sha256, analysis_status,
  scanner_build: "fixture-build", policy_version: "fixture-policy",
  score_schema_version: "2", coverage_percent: 100, publisher_verified: true,
});
function legacyRows(decisions: unknown[], scans: unknown[]) {
  mocks.from.mockImplementation((table: string) => table === "team_decisions"
    ? { select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: decisions, error: null }) }) }) }) }
    : { select: () => ({ in: async () => ({ data: scans, error: null }) }) });
}

async function exportsForFixture() {
  const guardrails = await GET(new Request("https://example.invalid/api/teams/team-1/policy-bundle"), context);
  const native = await GET(new Request("https://example.invalid/api/teams/team-1/policy-bundle?format=vscode"), context);
  expect(guardrails.status).toBe(200);
  expect(native.status).toBe(200);
  expect(guardrails.headers.get("cache-control")).toBe("private, no-store");
  return { bundle: await guardrails.json(), native: await native.json() };
}

describe("exact-release workspace policy export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "supabase" });
    mocks.role.mockResolvedValue("analyst");
  });

  it("keeps old approval pinned when a verified publisher has unknown and incomplete newer releases", async () => {
    legacyRows(
      [decision("old", "1.0.0"), decision("unknown-new", "1.1.0"), decision("incomplete-new", "1.2.0")],
      [scan("old", "1.0.0"), scan("incomplete-new", "1.2.0", digestB, "incomplete")],
    );
    const { bundle, native } = await exportsForFixture();
    expect(native).toEqual({
      "extensions.allowed": { "*": false, [fixtureId]: ["1.0.0"] },
      "extensions.autoUpdate": false,
    });
    expect(bundle.entries).toMatchObject([{ version: "1.0.0", artifact_sha256: digestA }]);
    expect(bundle.unresolved.map((row: { version: string }) => row.version)).toEqual(["1.1.0", "1.2.0"]);
  });

  it("withholds a same-version digest collision from both exports while retaining a separately approved release", async () => {
    legacyRows(
      [decision("first", "1.1.0"), decision("variant", "1.1.0"), decision("safe", "1.0.0")],
      [scan("first", "1.1.0"), scan("variant", "1.1.0", digestB), scan("safe", "1.0.0")],
    );
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false, [fixtureId]: ["1.0.0"] });
    expect(bundle.entries).toMatchObject([{ version: "1.0.0", artifact_sha256: digestA }]);
    expect(bundle.unresolved).toHaveLength(2);
    expect(bundle.unresolved.every((item: {reason: string}) => item.reason.includes("disagree"))).toBe(true);
  });

  it("does not infer equivalence when multiple complete same-digest reports lack registry/platform identity", async () => {
    legacyRows([decision("first", "1.0.0"), decision("second", "1.0.0")], [scan("first", "1.0.0"), scan("second", "1.0.0")]);
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false });
    expect(bundle.entries).toEqual([]);
    expect(bundle.unresolved).toHaveLength(2);
    expect(bundle.unresolved[0].reason).toContain("equivalence is not established");
  });

  it("withholds a version when a distinct decision has no usable artifact evidence", async () => {
    legacyRows([decision("empty", "1.0.0"), decision("safe", "1.0.0")], [scan("empty", "1.0.0", ""), scan("safe", "1.0.0")]);
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false });
    expect(bundle.entries).toEqual([]);
    expect(bundle.unresolved).toHaveLength(2);
  });

  it("allows duplicate decisions bound to one nonempty matched immutable scan", async () => {
    legacyRows([decision("same", "1.0.0"), {...decision("same", "1.0.0"), id:"duplicate-decision"}], [scan("same", "1.0.0")]);
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false, [fixtureId]: ["1.0.0"] });
    expect(bundle.entries).toHaveLength(1);
    expect(bundle.unresolved).toEqual([]);
  });

  it("withholds a valid approval when a competing scan joins to another release", async () => {
    legacyRows([decision("safe", "1.0.0"), decision("wrong", "1.0.0")], [scan("safe", "1.0.0"), scan("wrong", "9.9.9")]);
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false });
    expect(bundle.entries).toEqual([]);
    expect(bundle.unresolved).toHaveLength(2);
  });

  it.each(["review", "block"])("does not export a version where another exact report is %s", async (deny) => {
    legacyRows(
      [decision("allow", "1.1.0"), decision("deny", "1.1.0", deny)],
      [scan("allow", "1.1.0"), scan("deny", "1.1.0")],
    );
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false });
    expect(bundle.entries).toEqual([]);
    expect(bundle.unresolved[0]).toMatchObject({ version: "1.1.0", reason: expect.stringContaining("review or blocks") });
  });

  it("refuses selectors or invalid SemVer despite matching scan rows and preserves valid prerelease/build versions", async () => {
    const invalid = ["*", "latest", "stable", "1.x", "1.2", "1.2.3@linux-x64", "1.2.3\n", "01.2.3", "1.2.3-01", "1.2.3+build.42"];
    const versions = [...invalid, "1.2.3-rc.1+build.42"];
    legacyRows(versions.map((v,i)=>decision("version-"+i,v)), versions.map((v,i)=>scan("version-"+i,v)));

    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({ "*": false, [fixtureId]: ["1.2.3-rc.1+build.42"] });
    expect(bundle.entries).toMatchObject([{version:"1.2.3-rc.1+build.42"}]);
    expect(bundle.unresolved).toHaveLength(invalid.length);
  });

  it.each([
    {sha256:"not-a-digest"},
    {registry:"unrecognized-source"},
    {target_platform:["linux-x64"]},
    {target_platform:"garbage"},
    {target_platform:"undefined"},
    {target_platform:"unavailable"},
    {target_platform:"unknown"},
    {extension_id:"another.extension"},
    {version:"9.9.9"},
    {verified:false},
    {original_registry_artifact:false},
    {signature:{metadata_matches_artifact:false}},
    {signature:{package_integrity:{matched:false}}},
  ])("Cloudflare explicit malformed or negative nested identity cannot be ignored: %j", async (negative) => {
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "cloudflare" });
    mocks.workspace.mockResolvedValue({ decisions: [decision("safe", "1.0.0"), decision("negative", "1.0.0")] });
    const report = (id: string, overrides: object) => ({
      scan_id:id, extension_id:fixtureId, version:"1.0.0", artifact_sha256:digestA,
      report_json:JSON.stringify({extensions:[{extension_id:fixtureId,version:"1.0.0",analysis_status:"complete",
        artifact_identity:{registry:"vs-marketplace",target_platform:"linux-x64",sha256:digestA,...overrides}}]}),
    });
    mocks.privateDb.mockReturnValue({prepare:()=>({bind:()=>({all:async()=>({results:[report("safe",{}),report("negative",negative)]})})})});
    mocks.readReport.mockImplementation(async (_id, body) => body);
    const { bundle,native }=await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual({"*":false});
    expect(bundle.entries).toEqual([]);
    expect(bundle.unresolved).toHaveLength(2);
    expect(bundle.unresolved[0].reason).toContain("invalid artifact evidence");
  });

  it.each([
    {metadata_matches_artifact:false},
    {package_integrity:{matched:false}},
  ])("explicit negative signature blocks a unique or repeated immutable scan: %j", async (signature) => {
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "cloudflare" });
    const report={scan_id:"same",extension_id:fixtureId,version:"1.0.0",artifact_sha256:digestA,
      report_json:JSON.stringify({extensions:[{extension_id:fixtureId,version:"1.0.0",analysis_status:"complete",
        artifact_identity:{registry:"vs-marketplace",target_platform:"linux-x64",sha256:digestA,signature}}]})};
    mocks.privateDb.mockReturnValue({prepare:()=>({bind:()=>({all:async()=>({results:[report]})})})});
    mocks.readReport.mockImplementation(async (_id, body) => body);
    for (const decisions of [[decision("same","1.0.0")],[decision("same","1.0.0"),{...decision("same","1.0.0"),id:"duplicate"}]]) {
      mocks.workspace.mockResolvedValue({decisions});
      const { bundle,native }=await exportsForFixture();
      expect(native["extensions.allowed"]).toEqual({"*":false});
      expect(bundle.entries).toEqual([]);
      expect(bundle.unresolved).toHaveLength(decisions.length);
    }
  });

  it.each([
    ["vs-marketplace", "openvsx", "linux-x64", "linux-x64", false],
    ["vs-marketplace", "vs-marketplace", "linux-x64", "win32-x64", false],
    ["vs-marketplace", "vs-marketplace", "linux-x64", "linux-x64", true],
  ] as const)("Cloudflare exact report registry/platform parity %s %s %s %s", async (leftRegistry, rightRegistry, leftPlatform, rightPlatform, permitted) => {
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "cloudflare" });
    mocks.workspace.mockResolvedValue({ decisions: [decision("first", "1.0.0"), decision("second", "1.0.0")] });
    const storedReport = (id: string, registry: string, target_platform: string) => ({
      scan_id: id, extension_id: fixtureId, version: "1.0.0", artifact_sha256: digestA,
      report_json: JSON.stringify({ metadata: { scanner_build: "fixture-build" }, extensions: [{
        extension_id: fixtureId, version: "1.0.0", analysis_status: "complete",
        artifact_identity: { registry, target_platform, sha256: digestA },
      }] }),
    });
    const reports = [storedReport("first", leftRegistry, leftPlatform), storedReport("second", rightRegistry, rightPlatform)];
    mocks.privateDb.mockReturnValue({ prepare: () => ({ bind: () => ({ all: async () => ({ results: reports, success: true }) }) }) });
    mocks.readReport.mockImplementation(async (_id, body) => body);
    const { bundle, native } = await exportsForFixture();
    expect(native["extensions.allowed"]).toEqual(permitted ? { "*": false, [fixtureId]: ["1.0.0"] } : { "*": false });
    expect(bundle.entries).toHaveLength(permitted ? 1 : 0);
    expect(bundle.unresolved).toHaveLength(permitted ? 0 : 2);
  });
});
