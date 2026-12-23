import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSelection, resolveSelection, SelectionError } from "./validation";

describe("parseSelection", () => {
  it("accepts one to five items and keeps only canonical input fields", () => {
    expect(parseSelection([{ extension_id: " Example.Tool ", version: " 1.2.0-rc.1 ", status: "completed" }]))
      .toEqual([{ extension_id: "example.tool", version: "1.2.0-rc.1" }]);
    expect(parseSelection([1, 2, 3, 4, 5].map(n => ({ extension_id: "example.tool" + n })))).toHaveLength(5);
  });

  it("deduplicates case and URI aliases even if the versions differ", () => {
    expect(() => parseSelection([
      { extension_id: "Example.Tool", version: "1.0.0" },
      { extension_id: "vscode:extension/example.tool", version: "2.0.0" },
    ])).toThrow(expect.objectContaining({ status: 400 }));
  });

  it.each([
    { value: null }, { value: [] }, { value: [null] }, { value: [{}] },
    { value: [{ extension_id: 7 }] }, { value: [{ extension_id: "../../example.tool" }] },
    { value: [{ extension_id: "example.tool", version: 1 }] },
    { value: [{ extension_id: "example.tool", version: "latest" }] },
    { value: [{ extension_id: "example.tool", version: "" }] },
    { value: [{ extension_id: "example.tool", version: "1".repeat(129) }] },
    { value: [{ extension_id: "example." + "a".repeat(129) }] },
    { value: [{ extension_id: "example.tool", registry: "unknown" }] },
    { value: [{ extension_id: "https://open-vsx.org/extension/example/tool", registry: "vs-marketplace" }] },
    { value: [{ extension_id: "vscode:extension/example.tool?" + "a".repeat(2048) }] },
    { value: [1, 2, 3, 4, 5, 6].map(n => ({ extension_id: "example.tool" + n })) },
  ])("rejects malformed or out-of-bounds input %#", ({ value }) => {
    expect(() => parseSelection(value)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

function gallery(versions = ["2.1.0"], asset = "Microsoft.VisualStudio.Code.Manifest") {
  return Response.json({ results: [{ extensions: [{
    publisher: { publisherName: "Example" }, extensionName: "tool",
    versions: versions.map(version => ({ version, files: asset ? [{ assetType: asset }] : [] })),
  }] }] });
}

describe("resolveSelection", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pins the latest concrete release with registry spelling and respects explicit Open VSX URLs", async () => {
    vi.stubGlobal("fetch", async (url: string) => url.startsWith("https://open-vsx.org/")
      ? Response.json({ namespace: "Example", name: "editor", version: "3.0.0" })
      : gallery());
    await expect(resolveSelection(parseSelection([
      { extension_id: "https://open-vsx.org/extension/example/editor" },
      { extension_id: "example.tool" },
    ]))).resolves.toEqual([
      { extension_id: "Example.editor", version: "3.0.0", registry: "openvsx" },
      { extension_id: "Example.tool", version: "2.1.0", registry: "vs-marketplace" },
    ]);
  });

  it("accepts an existing historical release exactly and rejects an absent version", async () => {
    vi.stubGlobal("fetch", async () => gallery(["2.1.0", "1.0.0"]));
    await expect(resolveSelection([{ extension_id: "example.tool", version: "1.0.0" }])).resolves.toEqual([
      { extension_id: "Example.tool", version: "1.0.0", registry: "vs-marketplace" },
    ]);
    await expect(resolveSelection([{ extension_id: "example.tool", version: "1.0.1" }]))
      .rejects.toMatchObject({ status: 422 });
  });

  it("rejects a missing extension or a mismatched listing", async () => {
    vi.stubGlobal("fetch", async (url: string) => url.startsWith("https://open-vsx.org/")
      ? new Response(null, { status: 404 }) : gallery());
    await expect(resolveSelection([{ extension_id: "somebody.else" }])).rejects.toMatchObject({ status: 422 });
  });

  it("checks the selected historical package instead of inheriting current support", async () => {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const current = { version: "2.1.0", files: [{ assetType: "Microsoft.VisualStudio.Code.Manifest" }] };
      const old = { version: "1.0.0", files: [{ assetType: "Microsoft.VisualStudio.Services.Icons.Default" }] };
      const { flags } = JSON.parse(String(init.body));
      return Response.json({ results: [{ extensions: [{
        publisher: { publisherName: "Example" }, extensionName: "tool",
        versions: (flags & 1) && (flags & 2) && !(flags & 512) ? [current, old] : [current],
      }] }] });
    });
    await expect(resolveSelection([{ extension_id: "example.tool", version: "1.0.0" }]))
      .rejects.toMatchObject({ status: 422, message: expect.stringContaining("support") });
  });

  it("pins Open VSX fallback to its exact version endpoint on confirmed Marketplace misses", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.startsWith("https://open-vsx.org/")) return Response.json({ results: [{ extensions: [] }] });
      return Response.json({ namespace: "Example", name: "tool", version: url.endsWith("/1.0.0") ? "1.0.0" : "3.0.0" });
    });
    await expect(resolveSelection([{ extension_id: "example.tool", version: "1.0.0" }]))
      .resolves.toEqual([{ extension_id: "Example.tool", version: "1.0.0", registry: "openvsx" }]);
  });

  it("keeps a registry card's explicit source when the same identifier exists in both registries", async () => {
    vi.stubGlobal("fetch", async (url: string) => url.startsWith("https://open-vsx.org/")
      ? Response.json({ namespace: "example", name: "tool", version: "3.0.0" }) : gallery());
    await expect(resolveSelection(parseSelection([{ extension_id: "example.tool", registry: "openvsx" }])))
      .resolves.toEqual([{ extension_id: "example.tool", version: "3.0.0", registry: "openvsx" }]);
  });

  it("refuses listings without confirmed support or an exact version", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(gallery(["2.0.0"], "Microsoft.VisualStudio.Services.Icons.Default"))
      .mockResolvedValueOnce(gallery(["2.0.0"], ""))
      .mockResolvedValueOnce(gallery(["latest"])));
    const selection = [{ extension_id: "example.tool" }];
    await expect(resolveSelection(selection)).rejects.toMatchObject({ status: 422 });
    await expect(resolveSelection(selection)).rejects.toMatchObject({ status: 503 });
    await expect(resolveSelection(selection)).rejects.toMatchObject({ status: 503 });
  });

  it("reports transient registry failures without exposing upstream details", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("private upstream detail"); });
    const result = resolveSelection([{ extension_id: "example.tool" }]);
    await expect(result).rejects.toBeInstanceOf(SelectionError);
    await expect(result).rejects.toMatchObject({ status: 503, message: expect.not.stringContaining("private") });
  });

  it("rejects a malformed registry version even when it could be coerced to a digit string", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ namespace: "example", name: "tool", version: 123 }));
    await expect(resolveSelection([{ extension_id: "example.tool", registry: "openvsx" }]))
      .rejects.toMatchObject({ status: 503 });
  });
});
