import { afterEach, expect, it, vi } from "vitest";
const context = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
import { privateDb } from "./cloudflarePrivate";

afterEach(() => { vi.unstubAllEnvs(); context.mockReset(); });

it("preserves legacy fallback before cutover but refuses it in declared fresh mode", () => {
  const primary = {}, previous = {}, legacy = {};
  context.mockReturnValue({ env: { ABSCISSA_REGISTRY: legacy } });
  expect(privateDb()).toBe(legacy);
  vi.stubEnv("ABSCISSA_FRESH_SCAN_GENERATION", "1");
  expect(() => privateDb()).toThrow(/private storage is not available/);
  context.mockReturnValue({ env: {
    ABSCISSA_FRESH_SCAN_GENERATION:"1", ABSCISSA_SCAN_DATA:primary, ABSCISSA_PREVIOUS_SCAN_DATA:previous, ABSCISSA_LEGACY_SCAN_DATA:legacy,
  } });
  expect(privateDb()).toBe(primary);
  context.mockReturnValue({ env: {
    ABSCISSA_FRESH_SCAN_GENERATION:"1", ABSCISSA_SCAN_DATA:legacy, ABSCISSA_PREVIOUS_SCAN_DATA:previous, ABSCISSA_LEGACY_SCAN_DATA:legacy,
  } });
  expect(() => privateDb()).toThrow(/private storage is not available/);
});
