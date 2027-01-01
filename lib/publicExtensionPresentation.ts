import type { PublicListResult } from "./publicExtensionResults";

export const publicStatusLabels: Record<PublicListResult["status"], string> = {
  pass: "Published artifact allows", fail: "Needs attention", unreviewed: "Unreviewed",
  invalid: "Invalid entry", unavailable: "Lookup unavailable",
};

const priority: Record<PublicListResult["status"], number> = {
  fail: 0, invalid: 0, unavailable: 0, unreviewed: 1, pass: 2,
};

export function presentPublicResults(results: readonly PublicListResult[]) {
  const counts: Record<PublicListResult["status"], number> = {
    pass: 0, fail: 0, unreviewed: 0, invalid: 0, unavailable: 0,
  };
  for (const result of results) counts[result.status]++;
  const ordered = [...results].sort((a, b) => priority[a.status] - priority[b.status] || a.line - b.line);
  return { counts, ordered };
}
