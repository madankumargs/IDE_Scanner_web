import { describe, expect, it } from "vitest";
import { filterSortPage } from "./publicCatalogQuery";

const rows = Array.from({length: 245}, (_, i) => ({ extension_id: `p.ext${String(i).padStart(3,"0")}`, version: "1", display_name: `Extension ${i}`, publisher: "p", decision: "review", severity: "HIGH", scanned_at: "2026-01-01" }));
describe("catalog query", () => {
  it("finds a match beyond the first source chunk before paging", () => {
    const result = filterSortPage(rows, {filter: "p.ext244", page: 1});
    expect(result.items.map(row=>row.extension_id)).toEqual(["p.ext244"]);
    expect(result.total).toBe(245);
    expect(result.matches).toBe(1);
  });
  it("has stable, disjoint pages even when timestamps tie", () => {
    const first=filterSortPage([...rows].reverse(), {page: 1});
    const second=filterSortPage(rows, {page: 2});
    expect(first.items).toHaveLength(24);
    expect(first.items[0].extension_id).toBe("p.ext000");
    expect(new Set([...first.items,...second.items].map(row=>row.extension_id)).size).toBe(48);
  });
});
