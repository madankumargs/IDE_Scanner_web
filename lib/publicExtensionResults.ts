import { mapPublicLookups, type PublicListEntry } from "./publicExtensionList";
import type { GateResult } from "./gateLookup";

export type PublicListResult = {
  line: number;
  extension?: string;
  version?: string;
  canonicalExtension?: string;
  status: "pass" | "fail" | "unreviewed" | "invalid" | "unavailable";
  reason: string;
  report?: string | null;
  analyzedAt?: string | null;
  artifact?: { registry: "vs-marketplace" | "openvsx"; targetPlatform: string; sha256: string };
  lastAnalyzed?: { version: string; scannedAt: string; report: string | null; assessmentCurrent: boolean } | null;
  historyUnavailable?: boolean;
};

// Item 04 adds these optional fields to the gate result.
type HistoricalGateFields = {
  last_analyzed?: { version: string; scanned_at: string; report: string; assessment_current: boolean } | null;
  last_analyzed_status?: "available" | "unavailable" | "not_requested";
};
type Assessment = Omit<PublicListResult, "line" | "extension" | "version">;
const publicReport = (value: string | null) =>
  value && /^\/extensions\/[^/?#]+\/versions\/[^/?#]+\/scans\/[^/?#]+$/.test(value) ? value : null;

/** Share the gate's policy result while exposing only public summary fields. */
export async function assessPublicExtensionList(
  entries: PublicListEntry[],
  lookup: (check: { extension: string; version: string }) => Promise<GateResult>,
): Promise<PublicListResult[]> {
  const unique = new Map<string, { extension: string; version: string }>();
  const key = (entry: { extension: string; version: string }) => `${entry.extension.toLowerCase()}@${entry.version}`;
  for (const entry of entries) {
    if (!entry.error && !unique.has(key(entry))) unique.set(key(entry), { extension: entry.extension, version: entry.version });
  }
  const assessed = await mapPublicLookups([...unique.entries()], async ([id, check]): Promise<readonly [string, Assessment]> => {
    try {
      const result: GateResult & HistoricalGateFields = await lookup(check);
      const canonical = result.checked.extension_id;
      const registry = result.checked.registry;
      const platform = result.checked.target_platform;
      const sha256 = result.checked.artifact_sha256;
      if (result.verdict !== "unreviewed" &&
        (typeof canonical !== "string" || canonical.toLowerCase() !== check.extension.toLowerCase()
          || result.checked.version !== check.version
          || (registry !== "vs-marketplace" && registry !== "openvsx")
          || typeof platform !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(platform)
          || /^(unknown|unspecified|none|null)$/i.test(platform)
          || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256))) {
        throw new Error("Exact release identity could not be verified.");
      }
      const canonicalExtension = typeof canonical === "string" && canonical.toLowerCase() === check.extension.toLowerCase()
        ? canonical : undefined;
      return [id, {
        status: result.verdict,
        reason: result.verdict === "pass" ? "The published assessment allows this specific artifact. Verify the provider, platform and digest against your installation." : result.reason,
        canonicalExtension,
        ...(result.verdict !== "unreviewed" && (registry === "vs-marketplace" || registry === "openvsx") &&
          typeof platform === "string" && typeof sha256 === "string"
          ? { artifact: { registry, targetPlatform: platform, sha256 } } : {}),
        report: publicReport(result.report),
        analyzedAt: typeof result.checked.scanned_at === "string" ? result.checked.scanned_at : null,
        historyUnavailable: result.verdict === "unreviewed" && result.last_analyzed_status === "unavailable",
        lastAnalyzed: result.last_analyzed && result.last_analyzed.version !== check.version ? {
          version: result.last_analyzed.version, scannedAt: result.last_analyzed.scanned_at,
          report: publicReport(result.last_analyzed.report), assessmentCurrent: result.last_analyzed.assessment_current,
        } : null,
      }] as const;
    } catch {
      return [id, { status: "unavailable", reason: "The analysis service could not complete this lookup. Try again." }] as const;
    }
  });
  const byId = new Map(assessed);
  return entries.map(entry => entry.error
    ? { line: entry.line, status: "invalid", reason: entry.error }
    : { line: entry.line, extension: entry.extension, version: entry.version, ...byId.get(key(entry))! });
}
