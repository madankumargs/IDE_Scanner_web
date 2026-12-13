import { track } from "@vercel/analytics";
import { trackGoogleEvent } from "./googleAnalytics";
import { sendFirstPartyEvent } from "./firstPartyAnalytics";

type BaseEvent = {
  source_route: string;
};

export type ProductEvent =
  | (BaseEvent & { name: "public_search_submitted"; query_length: number })
  | (BaseEvent & { name: "catalog_result_opened"; registry: string })
  | (BaseEvent & { name: "public_report_viewed"; public_outcome: string })
  | (BaseEvent & { name: "release_comparison_completed" })
  | (BaseEvent & { name: "workspace_signup_started"; entry_point: "deep_scan" | "monitor" | "report" | "account" })
  | (BaseEvent & { name: "workspace_created" })
  | (BaseEvent & { name: "deep_scan_requested" })
  | (BaseEvent & { name: "watch_created"; scope: "personal" | "team" })
  | (BaseEvent & { name: "report_monitor_setup_opened" })
  | (BaseEvent & { name: "report_monitor_completed" })
  | (BaseEvent & { name: "decision_created"; decision: "allow" | "review" | "block" | "exception" })
  | (BaseEvent & { name: "alert_delivered"; channel: "slack" | "email" | "webhook" | "jira" })
  | (BaseEvent & { name: "alert_acknowledged"; scope: "personal" | "team" })
  | (BaseEvent & { name: "team_badge_studio_opened"; badge_count: number })
  | (BaseEvent & { name: "team_badge_scan_requested"; mode: "exact_release" })
  | (BaseEvent & { name: "team_badge_created"; mode: "exact_release" })
  | (BaseEvent & { name: "team_badge_copied"; format: "markdown" | "html" })
  | (BaseEvent & { name: "team_badge_report_opened"; mode: "exact_release" })
  | (BaseEvent & { name: "team_badge_refresh_intent"; mode: "exact_release" });

/**
 * Product events intentionally exclude extension IDs, report content, artifact hashes,
 * user identifiers, email addresses, and notification targets. This makes the adapter
 * safe to import from server-rendered code as well as client interactions.
 */
export function trackProductEvent(event: ProductEvent): void {
  if (typeof window === "undefined") return;
  const { name, ...properties } = event;
  sendFirstPartyEvent(name, event.source_route);
  trackGoogleEvent(name, properties);
  track(name, properties);
}
