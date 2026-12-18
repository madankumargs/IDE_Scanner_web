import { expect, it, vi } from "vitest";
import { registryProductAsset, registryIndex } from "./registryAssets";
import { getPublicRegistryProduct } from "./publicRegistrySnapshot";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("server-only", () => ({}));

const publication = { release_id: "release", accuracy_gate_corpus_id: "corpus",
  accuracy_gate_corpus_version: "1", accuracy_gate_sha256: "a".repeat(64) };
const product = { extension: { id: "Example.Tool" }, versions: [], scans: [] };
const digest = "b".repeat(16);
const assets = { fetch: vi.fn(async (request: Request) => request.url ? Response.json({ publication, product, digest }) : new Response(null,{status:404})) };

it("serves only the requested shard when D1 cannot read and never downloads the full mirror", async () => {
  const remote = vi.fn();
  vi.stubGlobal("fetch",remote);
  try {
    const prepare = vi.fn(() => { throw new Error("D1_ERROR: daily row read limit"); });
    context.mockReturnValue({ env: { ASSETS: assets, ABSCISSA_REGISTRY: { prepare } } });
    await expect(getPublicRegistryProduct("EXAMPLE.Tool","summary")).resolves.toEqual(product);
    expect(prepare).toHaveBeenCalled();
    expect(assets.fetch.mock.calls[0][0].url).toBe("https://abscissa.dev/_registry/summary/example.tool.json");
    assets.fetch.mockResolvedValueOnce(new Response(null,{status:404}));
    await expect(getPublicRegistryProduct("missing.id")).resolves.toBeNull();
    expect(remote).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("requires matching active generations, product identities, paths and attestations", async () => {
  const read = (id:string, active?:string) => registryProductAsset(assets,id,"product",active);
  await expect(read("example.tool","registry-1-"+digest)).resolves.toEqual(product);
  await expect(read("example.tool","registry-1-other")).resolves.toBeNull();
  await expect(read("different.id")).resolves.toBeNull();
  await expect(read("../example.tool")).resolves.toBeNull();
  assets.fetch.mockResolvedValueOnce(Response.json({publication:{release_id:"r"},product,digest}));
  await expect(read("example.tool")).resolves.toBeNull();
  assets.fetch.mockResolvedValueOnce(Response.json({schema_version:1,inventory:{publication:{}}}));
  await expect(registryIndex(assets)).resolves.toBeNull();
});
