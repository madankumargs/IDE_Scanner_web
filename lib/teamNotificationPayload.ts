import { isIP } from "node:net";

type Alert = Record<string, unknown>;

export function genericWebhookMessage(alert: Alert) {
  const site = process.env.NEXT_PUBLIC_SITE_URL || "https://abscissa.dev";
  const extensionId = String(alert.extension_id || ""); const version = String(alert.version || "");
  const metadata = alert.metadata && typeof alert.metadata === "object" && !Array.isArray(alert.metadata) ? alert.metadata as Record<string, unknown> : {};
  return {
    event: "guardrails.monitoring_alert",
    alert: { id: String(alert.id || ""), kind: String(alert.kind || ""), severity: alert.severity || "INFORMATIONAL", title: String(alert.title || ""), summary: String(alert.summary || ""), created_at: String(alert.created_at || "") },
    artifact: { extension_id: extensionId, version, report_url: `${site}/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}` },
    badge: { refresh_recommended: metadata.badge_refresh_recommended === true, baseline_version: typeof metadata.baseline_version === "string" ? metadata.baseline_version : null },
  };
}

/** The same exact Slack webhook contract applies at registration and send time. */
export function isSlackWebhookUrl(value: string): boolean {
  return value === value.trim() && /^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+$/.test(value);
}

export function isSafeWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname || url.port) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    // WHATWG URL exposes IPv6 literals with brackets, which isIP does not
    // recognize; conservatively disallow literal IPv6 webhook destinations.
    if (host.startsWith("[") || host.endsWith("]")) return false;
    if (!host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".localdomain") || host.endsWith(".internal") || host === "home.arpa" || host.endsWith(".home.arpa")) return false;
    return !isPrivateAddress(host);
  } catch { return false; }
}

function isPrivateAddress(host: string): boolean {
  if (isIP(host) !== 4) return false;
  const [first, second] = host.split(".").map(Number);
  return first === 10 || first === 127 || first === 0 || first === 100 && second >= 64 && second <= 127 || first >= 224 || first === 169 && second === 254 || first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168;
}
