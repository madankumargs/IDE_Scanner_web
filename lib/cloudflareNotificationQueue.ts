import type { PrivateDatabase } from "@/lib/cloudflarePrivate";
import { CLOUDFLARE_TARGET_PREFIX, NotificationTargetAuthenticationError, requireNotificationKey, revealCloudflareTarget } from "./notificationTargetEnvelope";
import { isSafeWebhookUrl, isSlackWebhookUrl } from "./teamNotificationPayload";

type DeliveryRequest = (kind: string, target: string, payload: unknown) => {
  destination: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
};

export const MAX_NOTIFICATION_DELIVERY_ATTEMPTS = 6;

export function notificationRetryAt(attempts: number, now = Date.now()): string {
  const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 5));
  return new Date(now + delayMinutes * 60_000).toISOString();
}

/** Deliver due D1-backed workspace notifications from either cron entrypoint. */
export async function deliverCloudflareNotifications(
  db: PrivateDatabase,
  now = new Date().toISOString(),
  deliveryRequest?: DeliveryRequest,
  encryptionKey = "",
) {
  // Misconfiguration must not consume delivery attempts, even for legacy rows.
  requireNotificationKey(encryptionKey);
  // Email and Jira require the authenticated delivery route. Filter before
  // applying the queue limit so those jobs neither lose attempts nor block webhooks.
  const workerFilter = deliveryRequest ? "" : `
    AND kind NOT IN ('email_resend','jira_cloud')
    AND (CASE WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.provider'), '') ELSE '' END) NOT IN ('email_resend','jira_cloud')
    AND (kind IN ('slack_webhook','generic_webhook') OR target LIKE 'https://hooks.slack.com/services/%')
    AND (target LIKE 'https://%' OR target LIKE '${CLOUDFLARE_TARGET_PREFIX}%')
  `;
  const pending = await db
    .prepare(`SELECT id,kind,target,payload_json,attempts FROM app_notification_deliveries WHERE status IN ('pending','failed') AND next_attempt_at<=?${workerFilter} ORDER BY created_at LIMIT 50`)
    .bind(now)
    .all<Record<string, unknown>>();
  let sent = 0;
  let failed = 0;
  let deadLettered = 0;
  let deferred = 0;
  for (const row of pending.results) {
    const attempts = Number(row.attempts || 0) + 1;
    try {
      const payload = JSON.parse(String(row.payload_json || "{}"));
      const target = revealCloudflareTarget(String(row.target), encryptionKey);
      const kind = String(row.kind || "generic_webhook");
      const delivery = (deliveryRequest ?? workerSafeDelivery)(kind, target, payload);
      const response = await fetch(delivery.destination, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json", "User-Agent": "GuardRails-Notification-Delivery/1.0", ...delivery.headers },
        body: JSON.stringify(delivery.payload),
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`Notification endpoint returned ${response.status}`);
    } catch (error) {
      if (error instanceof NotificationTargetAuthenticationError) {
        // A wrong runtime key and corrupt ciphertext are indistinguishable.
        // Delay this row without consuming a real delivery attempt; the
        // operator can correct the key rather than permanently lose work.
        await db.prepare("UPDATE app_notification_deliveries SET last_error=?,next_attempt_at=? WHERE id=?")
          .bind("Notification target could not be authenticated.", new Date(new Date(now).getTime() + 30 * 60_000).toISOString(), String(row.id)).run();
        deferred += 1;
        continue;
      }
      // Provider/network exceptions may embed a destination or credentials.
      const message = "Notification delivery failed or target is unavailable.";
      const status = attempts >= MAX_NOTIFICATION_DELIVERY_ATTEMPTS ? "dead_letter" : "failed";
      await db.prepare("UPDATE app_notification_deliveries SET status=?,attempts=?,last_error=?,next_attempt_at=? WHERE id=?")
        .bind(status, attempts, message, notificationRetryAt(attempts), String(row.id)).run();
      failed += 1;
      if (status === "dead_letter") deadLettered += 1;
      continue;
    }
    // D1 failures are infrastructure failures, not provider exceptions.
    await db.prepare("UPDATE app_notification_deliveries SET status='sent',attempts=?,delivered_at=?,last_error=NULL WHERE id=?")
      .bind(attempts, new Date().toISOString(), String(row.id)).run();
    sent += 1;
  }
  return { attempted: pending.results.length, sent, failed, dead_lettered: deadLettered, deferred };
}

function workerSafeDelivery(kind: string, target: string, payload: unknown) {
  const input = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown> : {};
  const isSlack = isSlackWebhookUrl(target);
  if (kind === "slack_webhook" || isSlack) {
    if (!isSlack) throw new Error("The stored Slack target is no longer allowed.");
    return { destination: target, payload: input.text ? input : { text: `${String(input.extension_id || "extension")}@${String(input.target_version || input.version || "new release")}: ${String(input.message || input.summary || "A watched extension release changed.")}` }, headers: { "X-GuardRails-Event": String(input.event || "monitoring_alert") } };
  }
  if (kind !== "generic_webhook" || !isSafeWebhookUrl(target)) throw new Error("This notification provider requires the authenticated delivery route.");
  const safePayload = { ...input };
  delete safePayload.provider;
  return { destination: target, payload: safePayload, headers: { "X-GuardRails-Event": String(input.event || "monitoring_alert") } };
}
