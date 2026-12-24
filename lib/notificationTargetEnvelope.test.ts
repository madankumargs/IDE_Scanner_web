import { describe, expect, it } from "vitest";
import { CLOUDFLARE_TARGET_PREFIX, decryptNotificationTarget, encryptNotificationTarget, revealCloudflareTarget, sealCloudflareTarget } from "./notificationTargetEnvelope";

const key = "fake-test-encryption-key-only";
const target = '{"site":"https://example.atlassian.net","api_token":"fake-provider-token"}';

describe("Cloudflare notification target envelopes", () => {
  it("seals new targets with randomized, authenticated ciphertext and copies a sealed target without opening it", () => {
    const sealed = sealCloudflareTarget(target, key);
    expect(sealed.startsWith(CLOUDFLARE_TARGET_PREFIX)).toBe(true);
    expect(sealed).not.toContain("fake-provider-token");
    expect(sealed).not.toContain("example.atlassian.net");
    expect(sealCloudflareTarget(target, key)).not.toBe(sealed);
    expect(sealCloudflareTarget(sealed, key)).toBe(sealed);
    expect(revealCloudflareTarget(sealed, key)).toBe(target);
    expect(decryptNotificationTarget(encryptNotificationTarget(target, key), key)).toBe(target);
  });

  it("reads legacy raw destinations only when a key is configured", () => {
    expect(revealCloudflareTarget(target, key)).toBe(target);
    expect(() => revealCloudflareTarget(target, "")).toThrow("not configured");
    expect(() => sealCloudflareTarget(target, "")).toThrow("not configured");
  });

  it("does not accept malformed versions, extra fields, noncanonical encoding or a wrong authentication key", () => {
    const envelope = sealCloudflareTarget(target, key);
    const malformed = [envelope + ".junk", envelope.replace("v1.", "v2."),
      envelope.replace("v1.", "v1.="), CLOUDFLARE_TARGET_PREFIX + "v1.a.b.c"];
    for (const value of malformed) {
      expect(() => sealCloudflareTarget(value, key)).toThrow("Notification target is invalid.");
      expect(() => revealCloudflareTarget(value, key)).toThrow("Notification target is invalid.");
    }
    expect(() => revealCloudflareTarget(envelope, "wrong-fake-key")).toThrow("Notification target could not be authenticated.");
  });
});
