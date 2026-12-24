import { beforeEach, describe, expect, it, vi } from "vitest";

const { getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog, lookupGateVerdict, isValidGateCheck, rankAlternatives, publicDb, getActiveRuleCatalog, getPublicStatus, mcpOAuthToken } = vi.hoisted(() => ({
  getBadgeDecision: vi.fn(),
  getPublicVersionSummary: vi.fn(),
  getPublicAnalysisHistory: vi.fn(),
  getPublicInventory: vi.fn(),
  getPublishedVersionScanProduct: vi.fn(),
  listCatalog: vi.fn(),
  lookupGateVerdict: vi.fn(),
  isValidGateCheck: vi.fn(),
  rankAlternatives: vi.fn(),
  publicDb: vi.fn(),
  getActiveRuleCatalog: vi.fn(),
  getPublicStatus: vi.fn(),
  mcpOAuthToken: vi.fn(),
}));

vi.mock("@/lib/productData", () => ({ getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog }));
vi.mock("@/lib/gateLookup", () => ({ lookupGateVerdict, isValidGateCheck }));
vi.mock("@/lib/alternatives", () => ({ rankAlternatives }));
vi.mock("@/lib/supabase", () => ({ publicDb }));
vi.mock("@/lib/trustTiers", () => ({ deriveTrustTier: vi.fn(() => ({ tier: "verified", summary: "Verified" })) }));
vi.mock("@/lib/activeRuleCatalog", () => ({ getActiveRuleCatalog }));
vi.mock("@/lib/publicStatus", () => ({ getPublicStatus }));
vi.mock("@/lib/mcpOAuth", () => ({ mcpOAuthToken }));

import { POST } from "./route";

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://abscissa.dev/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}


describe("MCP exact gate recommendation",()=>{
  beforeEach(()=>{
    delete process.env.MCP_ACCESS_TOKEN;
    delete process.env.MCP_REQUIRE_AUTH;
    vi.clearAllMocks();
    isValidGateCheck.mockReturnValue(true);
    mcpOAuthToken.mockResolvedValue(null);
    publicDb.mockReturnValue(null);
  });
  it("versionless risk never recommends even if a badge says allow",async()=>{
    getBadgeDecision.mockResolvedValue({found:true,decision:"allow",version:"1.2.3"});
    const response=await POST(request({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"check_extension_risk",arguments:{extension:"publisher.name"}}}));
    const body=await response.json();expect(JSON.parse(body.result.content[0].text)).toMatchObject({verdict:"unreviewed",recommendation:"needs human review",version:null});
    expect(getBadgeDecision).not.toHaveBeenCalled();expect(lookupGateVerdict).not.toHaveBeenCalled();
  });
  it("never describes a gate-failed allow classification as safe and needs no legacy database",async()=>{
    lookupGateVerdict.mockResolvedValue({verdict:"fail",decision:"allow",severity:"LOW",reason:"Related release unreviewed",coverage_percent:100,report:"/extensions/publisher.name"});
    const response=await POST(request({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"check_extension_risk",arguments:{extension:"publisher.name",version:"1.2.3"}}}));
    const body=await response.json();
    expect(lookupGateVerdict).toHaveBeenCalledWith({extension:"publisher.name",version:"1.2.3"},false);
    expect(publicDb).not.toHaveBeenCalled();
    const value=JSON.parse(body.result.content[0].text);
    expect(value).toMatchObject({verdict:"fail",decision:"allow",recommendation:"do not recommend"});
  });
});
