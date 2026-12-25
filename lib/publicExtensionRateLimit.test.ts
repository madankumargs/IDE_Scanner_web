import { beforeEach, describe, expect, it, vi } from "vitest";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
import { checkPublicExtensionRateLimit } from "./publicExtensionRateLimit";

const request = () => new Request("https://example.test/api/public/extension-list", {
  headers: { "cf-connecting-ip": "192.0.2.1" },
});

beforeEach(() => context.mockReset());

describe("public extension limiter", () => {
  it("uses its own binding and a client key", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    context.mockReturnValue({ env: { PUBLIC_EXTENSION_LOOKUP_LIMIT: { limit } } });
    expect(await checkPublicExtensionRateLimit(request())).toBe("allowed");
    expect(limit).toHaveBeenCalledWith({ key: "public-extension-list:192.0.2.1" });
    limit.mockResolvedValue({ success: false });
    expect(await checkPublicExtensionRateLimit(request())).toBe("limited");
  });
  it("fails closed without edge identity, binding, or successful service", async () => {
    expect(await checkPublicExtensionRateLimit(new Request("https://example.test"))).toBe("unavailable");
    context.mockReturnValueOnce({ env: {} }).mockImplementationOnce(() => { throw new Error("offline"); });
    expect(await checkPublicExtensionRateLimit(request())).toBe("unavailable");
    expect(await checkPublicExtensionRateLimit(request())).toBe("unavailable");
  });
});
