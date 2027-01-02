import { describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publicRegistrySnapshot", () => ({ getPublicRegistryProduct: read }));
import { GET } from "./route";

// Exact public release identity from the checked-in inventory fixture.
const identity = { id: "Angular.ng-template", version: "22.2.0", scanId: "692c7818-5ff9-4688-a015-ee9ff8b56b8f", sha256: "212ec6414ed6692caf79c30bfb9c85c9aa600ddb2eb2b45f48c41d68000a4b36" };
function request(values = identity) {
  return new Request(`https://example.test/api/public/selection-registry?${new URLSearchParams(values)}`);
}

describe("dormant public selection registry", () => {
  it("does not read public data for a valid identity before budget approval", async () => {
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(read).not.toHaveBeenCalled();
  });
  it("does not read public data for a well-formed unknown identity", async () => {
    expect((await GET(request({ ...identity, id: "unknown.tool" }))).status).toBe(503);
    expect(read).not.toHaveBeenCalled();
  });
  it.each(["&version=2", "&unexpected=1", "&id=other.tool"])("rejects extra or repeated parameters %s without reads", async suffix => {
    expect((await GET(new Request(request().url + suffix))).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
  it("rejects malformed identities without reads", async () => {
    expect((await GET(request({ ...identity, sha256: "bad" }))).status).toBe(400);
    expect((await GET(request({ ...identity, version: "latest" }))).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
});
