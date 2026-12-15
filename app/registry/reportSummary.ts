// Short descriptions for recurring scanner messages. Preserve specific findings verbatim.
const summaries = new Map([
  ["Open the exact artifact evidence.", "Open the report to see what was checked."],
  ["Correlated static evidence matches a realistic abuse path and needs manual verification.",
    "The scan flagged a combination of code patterns. Check what this version can access before installing it."],
  ["Sandbox observation evidence matched a realistic abuse path and needs manual verification.",
    "The extension showed potentially harmful behavior in a test environment. Review this version before installing it."],
  ["Analysis completed without actionable evidence or unapproved baseline changes.",
    "The scan found no issues requiring action or unapproved changes."],
]);

export function reportSummary(reason: string | undefined | null) {
  const text = reason?.trim() ?? "";
  return summaries.get(text) ?? text;
}
