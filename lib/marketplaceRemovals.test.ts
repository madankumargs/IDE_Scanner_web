import { describe, expect, it } from "vitest";
import { listMarketplaceRemovals } from "./marketplaceRemovals";

describe("Marketplace removal history", () => {
  it("finds the exact ID case-insensitively with Microsoft's reason and date", () => {
    const result = listMarketplaceRemovals("FARINAMFOGHI.data-science-notebook-assist", "malware", 1);
    expect(result.entries).toEqual([{ id: "farinamfoghi.data-science-notebook-assist", date: "2026-12-14", reason: "Malware" }]);
    expect(listMarketplaceRemovals(result.entries[0].id, "spam", 1).entries).toEqual([]);
  });

  it("paginates latest entries without overlap and clamps out-of-range pages", () => {
    const first = listMarketplaceRemovals("", "", 1);
    const second = listMarketplaceRemovals("", "", 2);
    expect(first.entries).toHaveLength(40);
    expect(first.entries.at(-1)!.date >= second.entries[0].date).toBe(true);
    expect(first.entries.some(({ id }) => second.entries.some((item) => item.id === id))).toBe(false);
    expect(listMarketplaceRemovals("", "", 99999).page).toBe(first.pages);
  });
});
