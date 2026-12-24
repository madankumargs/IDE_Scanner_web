import { describe, expect, it, vi } from "vitest";
import { configuredReportObjectReader } from "./cloudflare-report-object-reader.mjs";
import { encodeReportObject, readReportObject, MAX_COMPRESSED_BYTES } from "./cloudflare-report-object-storage.mjs";

const env = {
  ABSCISSA_REPORT_OBJECT_BUCKET: "fixture-private-bucket",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_REPORT_OBJECT_READ_TOKEN: "fixture-read-token",
};
const report = JSON.stringify({ metadata: { scanner_build: "fixture" }, extensions: [] });

describe("credentialed publication object read adapter", () => {
  it("is disabled unless explicitly configured and rejects partial configuration", () => {
    expect(configuredReportObjectReader({})).toBeUndefined();
    expect(() => configuredReportObjectReader({ ABSCISSA_REPORT_OBJECT_BUCKET: "fixture" })).toThrow(/not configured/);
    // A general account token alone must never become the object reader.
    expect(() => configuredReportObjectReader({ ...env, CLOUDFLARE_REPORT_OBJECT_READ_TOKEN: "", CLOUDFLARE_API_TOKEN: "broad" })).toThrow(/not configured/);
  });

  it("reads only the exact private object and passes the digest-verified report to publication", async () => {
    const { marker, body } = encodeReportObject(report);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(body, { headers: { "content-length": String(body.length) } }));
    const reader = configuredReportObjectReader(env, fetchImpl);
    expect(await readReportObject(reader, marker)).toBe(report);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${env.ABSCISSA_REPORT_OBJECT_BUCKET}/objects/${encodeURIComponent(marker.key)}`);
    expect(options).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer fixture-read-token", "Accept-Encoding": "identity" } });
    await expect(reader.get("../other")).rejects.toThrow(/Invalid report object key/);
  });

  it("fails closed for missing, oversized or denied objects", async () => {
    const { marker } = encodeReportObject(report);
    expect(await readReportObject(configuredReportObjectReader(env, vi.fn().mockResolvedValue(new Response(null, { status: 404 }))), marker)).toBeNull();
    await expect(readReportObject(configuredReportObjectReader(env, vi.fn().mockResolvedValue(new Response(null, { status: 403 }))), marker)).rejects.toThrow("HTTP 403");
    await expect(readReportObject(configuredReportObjectReader(env, vi.fn().mockResolvedValue(new Response("x", { headers: { "content-length": String(MAX_COMPRESSED_BYTES + 1) } }))), marker)).rejects.toThrow(/storage bounds/);
    await expect(readReportObject(configuredReportObjectReader(env, vi.fn().mockResolvedValue(new Response("x", { headers: { "content-length": "5" } }))), marker)).rejects.toThrow(/size mismatch/);
  });
});
