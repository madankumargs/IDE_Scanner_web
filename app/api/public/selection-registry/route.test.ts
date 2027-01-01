import { beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publicRegistrySnapshot", () => ({ getPublicRegistryProduct: read }));
import { GET } from "./route";

const sha = "a".repeat(64);
const identity = { id: "GitHub.codespaces", version: "1.18.16", scanId: "scan-1", sha256: sha };
const row = { extension_id: "github.codespaces", version: "1.18.16", latest_scan_id: "scan-1", artifact_sha256: sha, registry: "vs-marketplace" };
function request(values = identity) {
  return new Request(`https://example.test/api/public/selection-registry?${new URLSearchParams(values)}`);
}
beforeEach(() => { vi.resetAllMocks(); read.mockResolvedValue({ extension: { id: identity.id }, versions: [row] }); });

describe("public selection registry", () => {
  it("bounds concurrent public lookups and releases capacity after completion", async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    read.mockImplementation(async () => { await held; return { extension: { id: identity.id }, versions: [row] }; });
    const pending = Array.from({ length: 8 }, () => GET(request()));
    expect((await GET(request())).status).toBe(503);
    release();
    expect((await Promise.all(pending)).every(response => response.status === 200)).toBe(true);
    expect((await GET(request())).status).toBe(200);
  });
  it("returns only the explicit registry for the exact public release", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ registry: "vs-marketplace" });
    expect(read).toHaveBeenCalledExactlyOnceWith(identity.id, "summary");
  });

  it("preserves an explicit Open VSX registry", async () => {
    read.mockResolvedValue({ extension: { id: identity.id, registry: "openvsx" }, versions: [{ ...row, registry: "openvsx" }] });
    expect(await (await GET(request())).json()).toEqual({ registry: "openvsx" });
  });

  it.each([
    { extension_id: "other.tool" }, { version: "1.18.17" }, { latest_scan_id: "other" },
    { artifact_sha256: "b".repeat(64) }, { registry: undefined }, { registry: "unknown" },
  ])("rejects mismatched or missing evidence %#", async patch => {
    read.mockResolvedValue({ extension: { id: identity.id }, versions: [{ ...row, ...patch }] });
    expect((await GET(request())).status).toBe(404);
  });

  it("rejects conflicting rows and mismatched product identities", async () => {
    read.mockResolvedValueOnce({ extension: { id: identity.id }, versions: [row, { ...row, registry: "openvsx" }] });
    expect((await GET(request())).status).toBe(409);
    read.mockResolvedValueOnce({ extension: { id: "other.tool" }, versions: [row] });
    expect((await GET(request())).status).toBe(404);
  });

  it("rejects conflicting hashes and product registry metadata", async () => {
    read.mockResolvedValueOnce({ extension: { id: identity.id }, versions: [row, { ...row, artifact_sha256: "b".repeat(64) }] });
    expect((await GET(request())).status).toBe(409);
    read.mockResolvedValueOnce({ extension: { id: identity.id, registry: "openvsx" }, versions: [row] });
    expect((await GET(request())).status).toBe(409);
  });

  it("rejects malformed and repeated input before lookup, and fails closed on read errors", async () => {
    expect((await GET(request({ ...identity, sha256: "bad" }))).status).toBe(400);
    expect((await GET(new Request(request().url + "&version=2"))).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    read.mockRejectedValueOnce(new Error("unavailable"));
    expect((await GET(request())).status).toBe(503);
  });
});
