import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({lookup:vi.fn(),valid:vi.fn(()=>true)}));
vi.mock("@/lib/gateLookup",()=>({ lookupGateVerdict:mocks.lookup,isValidGateCheck:mocks.valid,GateLookupUnavailableError:class extends Error{} }));
import { GateLookupUnavailableError } from "@/lib/gateLookup";
import { GET } from "./route";
const request=()=>new Request("https://abscissa.dev/api/gate?extension=publisher.name&version=1.2.3");
describe("single gate canonical API",()=>{
  beforeEach(()=>vi.clearAllMocks());
  it("calls exact canonical gate without a legacy database and never caches a pass",async()=>{
    mocks.lookup.mockResolvedValue({verdict:"pass",scan_id:"current"});
    const response=await GET(request());expect(response.status).toBe(200);
    expect(mocks.lookup).toHaveBeenCalledWith({extension:"publisher.name",version:"1.2.3"},false);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({scan_id:"current"});
  });
  it("does not claim unreviewed on backend failure",async()=>{
    mocks.lookup.mockRejectedValue(new GateLookupUnavailableError());
    const response=await GET(request());expect(response.status).toBe(503);expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.not.toHaveProperty("verdict");
  });
  it("keeps fail and unreviewed HTTP contract",async()=>{
    mocks.lookup.mockResolvedValue({verdict:"fail"});
    expect((await GET(request())).status).toBe(422);
    mocks.lookup.mockResolvedValue({verdict:"unreviewed"});
    expect((await GET(request())).status).toBe(200);
  });
});
