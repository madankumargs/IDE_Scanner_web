import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const CLOUDFLARE_TARGET_PREFIX = "gr-target:";

export function requireNotificationKey(value: string): Buffer {
  if (!value) throw new Error("Outbound notification encryption is not configured.");
  return createHash("sha256").update(value, "utf8").digest();
}

function invalidTarget(): Error {
  return new Error("Notification target is invalid.");
}

function decode(value: string, expectedLength?: number): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw invalidTarget();
  const bytes = Buffer.from(value, "base64url");
  if (!bytes.length || bytes.toString("base64url") !== value ||
      (expectedLength !== undefined && bytes.length !== expectedLength)) throw invalidTarget();
  return bytes;
}

function parseEnvelope(value: string) {
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw invalidTarget();
  return { iv: decode(parts[1], 12), tag: decode(parts[2], 16), ciphertext: decode(parts[3]) };
}

/** Shared v1 AES-256-GCM format; compatible with existing Supabase ciphertext. */
export function encryptNotificationTarget(value: string, secret: string): string {
  if (!value) throw invalidTarget();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", requireNotificationKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptNotificationTarget(value: string, secret: string): string {
  const key = requireNotificationKey(secret);
  try {
    const { iv, tag, ciphertext } = parseEnvelope(value);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw invalidTarget();
  }
}

export function isCloudflareTargetEnvelope(value: string): boolean {
  return value.startsWith(CLOUDFLARE_TARGET_PREFIX);
}

/** New queue writes never persist raw provider destinations. Existing sealed channels
 * are copied without decrypting; tag authentication occurs only at send time. */
export function sealCloudflareTarget(value: string, secret: string): string {
  requireNotificationKey(secret);
  if (isCloudflareTargetEnvelope(value)) {
    parseEnvelope(value.slice(CLOUDFLARE_TARGET_PREFIX.length));
    return value;
  }
  return CLOUDFLARE_TARGET_PREFIX + encryptNotificationTarget(value, secret);
}

/** Only invoke inside authorized delivery/test boundaries. Legacy raw
 * destinations remain readable, but still require configured encryption. */
export function revealCloudflareTarget(value: string, secret: string): string {
  requireNotificationKey(secret);
  if (!value) throw invalidTarget();
  return isCloudflareTargetEnvelope(value)
    ? decryptNotificationTarget(value.slice(CLOUDFLARE_TARGET_PREFIX.length), secret)
    : value;
}
