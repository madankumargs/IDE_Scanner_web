/** Zero is meaningful. Missing and malformed values must never render as a measured zero. */
export function reportScore(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

export function recordedScores(detail: Record<string, unknown>) {
  return { risk_score: reportScore(detail.risk_score), malware_score: reportScore(detail.malware_score) };
}
