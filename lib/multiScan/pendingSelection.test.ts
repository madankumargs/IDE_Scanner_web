import { afterEach, describe, expect, it, vi } from "vitest";
import { basketStorageKey, type BasketItem } from "./client";
import { clearPendingSelection, makePendingSelectionDestination, pendingSelectionFeedback, readPendingSelection, readStoredBasket, restorePendingSelection, updateStoredBasket } from "./pendingSelection";

const selected = { extension_id: "Publisher.Tool", version: "1.2.3+build.4", registry: "openvsx" as const };

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("pending selection handoff", () => {
  it("round trips the exact release through nested account and provider query parameters", () => {
    const destination = makePendingSelectionDestination(selected);
    const account = new URL("https://example.test/account");
    account.searchParams.set("next", destination);
    const provider = new URL("https://example.test/api/auth/google");
    provider.searchParams.set("next", account.searchParams.get("next")!);
    const restored = new URL(provider.searchParams.get("next")!, account.origin);
    expect(readPendingSelection(restored.searchParams)).toEqual({ kind: "selection", item: selected });
    expect(destination).toContain("%2B");
  });

  it.each([
    { ...selected, extension_id: "../evil" }, { ...selected, extension_id: "a" },
    { ...selected, version: "latest" }, { ...selected, version: "" },
    { ...selected, registry: "unknown" }, { ...selected, registry: undefined },
  ])("rejects invalid selections %#", item => {
    expect(() => makePendingSelectionDestination(item as BasketItem)).toThrow();
    const params = new URLSearchParams({ addId: item.extension_id, addVersion: item.version });
    if (item.registry !== undefined) params.set("addRegistry", item.registry);
    expect(readPendingSelection(params)).toEqual({ kind: "invalid" });
  });

  it("rejects partial and repeated parameters and clears only its own parameters", () => {
    expect(readPendingSelection(new URLSearchParams("batch=abc"))).toEqual({ kind: "none" });
    expect(readPendingSelection(new URLSearchParams("addId=p.ext"))).toEqual({ kind: "invalid" });
    const url = new URL(makePendingSelectionDestination(selected), "https://example.test");
    url.searchParams.append("addId", "other.ext");
    url.searchParams.set("batch", "abc");
    url.hash = "status";
    expect(readPendingSelection(url.searchParams)).toEqual({ kind: "invalid" });
    clearPendingSelection(url);
    expect(url.pathname + url.search + url.hash).toBe("/workspace/multi-scanning?batch=abc#status");
  });

  it("adds, replaces in place across registries, and leaves a full basket intact", () => {
    const rows = ["p.one", "p.two", "p.three", "p.four"].map(extension_id => ({ extension_id }));
    const added = restorePendingSelection(rows, selected);
    expect(added.outcome).toBe("added");
    expect(added.items).toEqual([...rows, selected]);
    const replacement = { ...selected, extension_id: "publisher.tool", registry: "vs-marketplace" as const, version: "2.0" };
    const replaced = restorePendingSelection(added.items, replacement);
    expect(replaced.outcome).toBe("replaced");
    expect(replaced.items).toEqual([...rows, replacement]);
    const full = restorePendingSelection(replaced.items, { ...selected, extension_id: "other.tool" });
    expect(full.outcome).toBe("full");
    expect(full.items).toEqual(replaced.items);
  });

  it("names both releases when replacing and names the unadded release when full", () => {
    const previous = { extension_id: "publisher.tool", version: "1.0", registry: "vs-marketplace" as const };
    const replacement = restorePendingSelection([previous], selected);
    expect(pendingSelectionFeedback(selected, replacement)).toContain(
      "Replaced publisher.tool 1.0 (VS Marketplace) with Publisher.Tool 1.2.3+build.4 (Open VSX)",
    );
    const full = restorePendingSelection(["p.one", "p.two", "p.three", "p.four", "p.five"].map(extension_id => ({ extension_id })), selected);
    expect(pendingSelectionFeedback(selected, full)).toContain("Publisher.Tool 1.2.3+build.4 (Open VSX) was not added");
    expect(pendingSelectionFeedback(selected, full)).toContain("Remove one");
  });

  it("explains a replacement when the previous version was set to latest", () => {
    const replacement = restorePendingSelection([{ extension_id: "publisher.tool" }], selected);
    expect(pendingSelectionFeedback(selected, replacement)).toContain("Replaced publisher.tool latest (resolved on submission)");
  });

  it("reads the latest account basket inside the lock and never overwrites corrupt data", async () => {
    const key = basketStorageKey("alice");
    const saved = storage({ [key]: JSON.stringify([{ extension_id: "p.old" }]), [basketStorageKey("bob")]: "broken" });
    const request = vi.fn(async (_name: string, apply: () => unknown) => apply());
    vi.stubGlobal("navigator", { locks: { request } });
    vi.stubGlobal("localStorage", saved);
    const result = await updateStoredBasket("alice", rows => restorePendingSelection(rows, selected));
    expect(request).toHaveBeenCalledWith(key, expect.any(Function));
    expect(result.items).toEqual([{ extension_id: "p.old" }, selected]);
    expect(readStoredBasket(saved, "alice")).toEqual(result.items);
    await expect(updateStoredBasket("bob", rows => restorePendingSelection(rows, selected))).rejects.toThrow();
    expect(saved.getItem(basketStorageKey("bob"))).toBe("broken");
    expect(saved.setItem).toHaveBeenCalledTimes(1);
  });

  it("preserves stored data when a write fails or locking is unavailable", async () => {
    const key = basketStorageKey("alice");
    const saved = storage({ [key]: JSON.stringify([{ extension_id: "p.old" }]) });
    vi.stubGlobal("localStorage", saved);
    vi.stubGlobal("navigator", {});
    await expect(updateStoredBasket("alice", rows => restorePendingSelection(rows, selected))).rejects.toThrow(/safely/);
    vi.stubGlobal("navigator", { locks: { request: async (_name: string, apply: () => unknown) => apply() } });
    saved.setItem.mockImplementation(() => { throw new Error("quota"); });
    await expect(updateStoredBasket("alice", rows => restorePendingSelection(rows, selected))).rejects.toThrow("quota");
    expect(readStoredBasket(saved, "alice")).toEqual([{ extension_id: "p.old" }]);
  });
});
