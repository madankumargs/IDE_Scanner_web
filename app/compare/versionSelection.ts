export type VersionEvidence = { version?: string; scan_state?: string; latest_scan_id?: string | null };

type Version = { version?: string };

// Only order valid SemVer strings. A registry may contain other schemes, and
// array position or lexical ordering alone cannot establish a prior release.
function parseVersion(value: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match) return null;
  const prerelease = match[4]?.split(".") || [];
  if (prerelease.some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0"))) return null;
  return { core: match.slice(1, 4), prerelease };
}

function compareNumber(left: string, right: string) {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
}

function compareVersion(left: NonNullable<ReturnType<typeof parseVersion>>, right: NonNullable<ReturnType<typeof parseVersion>>) {
  for (let i = 0; i < 3; i++) {
    const result = compareNumber(left.core[i], right.core[i]);
    if (result) return result;
  }
  if (!left.prerelease.length || !right.prerelease.length) return Number(!left.prerelease.length) - Number(!right.prerelease.length);
  for (let i = 0; i < Math.max(left.prerelease.length, right.prerelease.length); i++) {
    const a = left.prerelease[i]; const b = right.prerelease[i];
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1;
    if (a === b) continue;
    const aNumber = /^\d+$/.test(a); const bNumber = /^\d+$/.test(b);
    if (aNumber && bNumber) return compareNumber(a, b);
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

export function chooseBaselineVersion(versions: Version[], preferred: string, target: string): string {
  const values = versions.map((item) => item.version || "").filter(Boolean);
  if (preferred) return preferred !== target && values.includes(preferred) ? preferred : "";
  const parsedTarget = parseVersion(target);
  const candidates = values.map((value) => ({ value, parsed: parseVersion(value) }));
  if (!parsedTarget || !values.includes(target) || candidates.some((candidate) => !candidate.parsed)) return "";
  let best: { value: string; parsed: NonNullable<ReturnType<typeof parseVersion>> } | null = null;
  for (const candidate of candidates) {
    if (!candidate.parsed || compareVersion(candidate.parsed, parsedTarget) >= 0) continue;
    if (!best || compareVersion(candidate.parsed, best.parsed) > 0) best = { value: candidate.value, parsed: candidate.parsed };
  }
  return best?.value || "";
}

const scanIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type ReportedEvidence = {
  kind: "complete" | "unavailable" | "unknown" | "pinned";
  label: string;
  scanId?: string;
};

/** Catalog metadata is a hint, never the comparison's final evidence. */
export function reportedEvidence(version?: VersionEvidence, pinnedScanId = ""): ReportedEvidence {
  if (pinnedScanId) {
    return {
      kind: "pinned",
      label: "Requested scan · verification required",
      ...(scanIdPattern.test(pinnedScanId) ? { scanId: pinnedScanId } : {}),
    };
  }
  if (version?.scan_state === "complete") {
    return version.latest_scan_id && scanIdPattern.test(version.latest_scan_id)
      ? { kind: "complete", label: "Completed scan listed", scanId: version.latest_scan_id }
      : { kind: "unknown", label: "Completed scan ID not reported" };
  }
  if (version?.scan_state === "not_scanned") return { kind: "unavailable", label: "No scan listed" };
  if (version?.scan_state === "incomplete") return { kind: "unavailable", label: "Incomplete scan listed" };
  if (version?.scan_state === "failed") return { kind: "unavailable", label: "Failed scan listed" };
  if (["pending", "queued", "running"].includes(version?.scan_state || "")) return { kind: "unavailable", label: "Scan not complete" };
  return { kind: "unknown", label: "Scan status not reported" };
}

/** Default only to an earlier release with completed scan metadata. An explicit
 * choice is still sent to the server for exact evidence verification. */
export function chooseEvidenceBaseline(versions: VersionEvidence[], preferred: string, target: string): string {
  if (preferred) return chooseBaselineVersion(versions, preferred, target);
  return chooseBaselineVersion(versions.filter((item) =>
    item.version === target || reportedEvidence(item).kind === "complete"), "", target);
}
