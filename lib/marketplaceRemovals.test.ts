import { describe, expect, it } from "vitest";
import { listMarketplaceRemovals } from "./marketplaceRemovals";

describe("Marketplace removal history", () => {
  it("finds the exact ID case-insensitively with Microsoft's reason and date", () => {
    const result = listMarketplaceRemovals("FARINAMFOGHI.data-science-notebook-assist", "malware", 1);
    expect(result.entries).toEqual([{ id: "farinamfoghi.data-science-notebook-assist", date: "2026-12-14", reason: "Malware" }]);
    expect(listMarketplaceRemovals(result.entries[0].id, "spam", 1).entries).toEqual([]);
  });

  it("preserves distinct removals of the same extension and filters by the recorded reason", () => {
    const id = "lazowskianton.buildsmith";
    expect(listMarketplaceRemovals(id, "", 1).entries).toEqual([
      { id, date: "2026-11-16", reason: "Untrustworthy" },
      { id, date: "2026-10-19", reason: "Spam" },
    ]);
    expect(listMarketplaceRemovals(id, "spam", 1).entries.map(({ date }) => date)).toEqual(["2026-10-19"]);
  });

  it("paginates latest entries without overlap and clamps out-of-range pages", () => {
    const first = listMarketplaceRemovals("", "", 1);
    const second = listMarketplaceRemovals("", "", 2);
    expect(first.entries).toHaveLength(40);
    expect(first.entries.at(-1)!.date >= second.entries[0].date).toBe(true);
    const eventKey = ({ id, date, reason }: (typeof first.entries)[number]) => JSON.stringify([id, date, reason]);
    const firstPage = new Set(first.entries.map(eventKey));
    expect(second.entries.some((item) => firstPage.has(eventKey(item)))).toBe(false);
    expect(listMarketplaceRemovals("", "", 99999).page).toBe(first.pages);
  });
});
