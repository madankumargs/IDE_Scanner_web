import "server-only";

import { decryptNotificationTarget, encryptNotificationTarget } from "@/lib/notificationTargetEnvelope";
import { runtimeEnv } from "@/lib/runtimeEnv";

export function encryptTarget(value: string): string {
  return encryptNotificationTarget(value, runtimeEnv("MONITORING_ENCRYPTION_KEY"));
}

export function decryptTarget(value: string): string {
  return decryptNotificationTarget(value, runtimeEnv("MONITORING_ENCRYPTION_KEY"));
}

export function outboundNotificationsConfigured(): boolean {
  return Boolean(runtimeEnv("MONITORING_ENCRYPTION_KEY") && runtimeEnv("NOTIFICATION_CRON_SECRET"));
}
