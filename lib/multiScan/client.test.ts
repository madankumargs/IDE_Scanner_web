import { describe, expect, it } from "vitest";
import { addBasketItem, basketStorageKey, resetAtLabel } from "./client";

describe("multi-scan client helpers", () => {
  it("keeps each account's registry basket in a separate storage namespace", () => {
    expect(basketStorageKey("alice")).not.toBe(basketStorageKey("bob"));
    expect(basketStorageKey("alice")).toContain("alice");
  });

  it("updates an existing extension, preserves selection order, and caps at five", () => {
    const items = ["a.one", "a.two", "a.three", "a.four", "a.five"].map(extension_id => ({ extension_id }));
    const blocked = addBasketItem(items, { extension_id: "a.six" });
    expect(blocked.items).toEqual(items);
    expect(blocked.error).toMatch(/five/);
    const updated = addBasketItem(items, { extension_id: "A.ONE", version: "2.0" });
    expect(updated.error).toBe("");
    expect(updated.items).toHaveLength(5);
    expect(updated.items[0]).toMatchObject({ extension_id: "A.ONE", version: "2.0" });
  });

  it("formats daily reset in UTC", () => {
    expect(resetAtLabel("2026-12-18T00:00:00.000Z").match(/UTC/g)).toHaveLength(1);
    expect(resetAtLabel("bad")).toBe("midnight UTC");
  });
});
