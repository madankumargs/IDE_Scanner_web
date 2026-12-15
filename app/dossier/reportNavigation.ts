const sections = ["overview", "readme", "changes", "alerts", "capabilities", "dependencies",
  "files", "versions", "publisher", "provenance", "coverage", "raw"] as const;
export type Section = typeof sections[number];
export type Filter = "notes" | "actionable";
export type Target = {
  section: Section;
  filter?: Filter;
  evidence?: number;
  preview?: "alerts" | "capabilities";
};

export function reportTarget(hash: string): Target | null {
  if (!hash) return { section: "overview" };
  if (hash === "notes" || hash === "actionable") return { section: "alerts", filter: hash };
  if (hash === "overview-alerts" || hash === "overview-capabilities")
    return { section: "overview", preview: hash === "overview-alerts" ? "alerts" : "capabilities" };
  if (/^evidence-\d+$/.test(hash)) return { section: "alerts", evidence: Number(hash.slice(9)) };
  const section = sections.find(id => id === hash);
  return section ? { section } : null;
}

// The overview and its first preview share a top edge. Keep the reading
// line above the panel's 96px scroll margin so landing there selects Overview.
export function visibleOverview(findings: number, capabilities: number, line = 80) {
  if (capabilities <= line) return "capabilities";
  return findings <= line ? "alerts" : "overview";
}

export function scrollReport(target: HTMLElement, block: ScrollLogicalPosition = "start") {
  target.focus({ preventScroll: true });
  target.scrollIntoView({
    block,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}
