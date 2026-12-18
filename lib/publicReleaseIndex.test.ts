import { expect, it, vi } from "vitest";
import { getCloudflareScanSummary } from "./cloudflareDeepScan";

const fixture = vi.hoisted(() => {
  const member = { id:"report", extension_id:"Example.Tool", version:"1", artifact_sha256:"a".repeat(64) };
  const first = vi.fn();
  const all = vi.fn();
  const prepare = vi.fn(() => ({ first, bind: () => ({ all, first }) }));
  return { member, first, all, prepare };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflarePrivate", () => ({privateDb: () => ({ prepare:fixture.prepare })}));
vi.mock("./registryAssets", () => ({
  registryAssets: () => ({}),
  registryProductAsset: async () => ({ scans:[{version:"1",scan:{...fixture.member,decision:"review"}}] }),
}));

it("reuses public rows for version misses, checks active release and drops rotated members", async () => {
  fixture.first.mockResolvedValue({id:"a"});
  fixture.all.mockResolvedValueOnce({results:[fixture.member]}).mockResolvedValueOnce({results:[]});
  await expect(getCloudflareScanSummary("example.tool","1")).resolves.toMatchObject({id:"report",decision:"review"});
  await expect(getCloudflareScanSummary("example.tool","0")).resolves.toBeNull();
  expect(fixture.all).toHaveBeenCalledTimes(1);
  fixture.first.mockResolvedValue({id:"b"});
  await expect(getCloudflareScanSummary("Example.Tool","1")).resolves.toBeNull();
  expect(fixture.all).toHaveBeenCalledTimes(2);
  fixture.first.mockResolvedValue(null);
  await expect(getCloudflareScanSummary("Example.Tool","1")).resolves.toBeNull();
});
