type ReviewState = {
  decision: string;
  actionableCount: number;
  capabilityCount: number;
};

export function reportAction({ decision, actionableCount, capabilityCount }: ReviewState) {
  if (actionableCount > 0) return { href: "#alerts", label: "Review findings" };
  if (decision === "allow") return { href: "#report-workflow", label: "Monitor this release" };
  if ((decision === "review" || decision === "block") && capabilityCount > 0) {
    return { href: "#capabilities", label: "Review access" };
  }
  return { href: "#coverage", label: "Check scan coverage" };
}
