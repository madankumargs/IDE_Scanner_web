import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), cloudflare: vi.fn(), owned: vi.fn(), ownedExact: vi.fn(), version: vi.fn(), exact: vi.fn(), server: vi.fn(), legacy: {} }));
vi.mock("@/lib/auth", () => ({ authenticated: mocks.auth }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: mocks.cloudflare, getCloudflareAuthorizedVersionProduct: mocks.owned, getCloudflareAuthorizedScanProduct: mocks.ownedExact }));
vi.mock("@/lib/cloudflarePrivate", () => ({ parseCookies: (header: string) => ({ gr_trial: header.split("gr_trial=")[1] || "" }) }));
vi.mock("@/lib/productData", () => ({ getVersionProduct: mocks.version, getVersionScanProduct: mocks.exact }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: mocks.server }));
vi.mock("@/lib/supabaseRuntime", () => ({ runtimeSupabase: () => mocks.legacy }));
import { requestScanEvidence } from "./requestScanEvidence";

describe("request-scoped evidence access", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.cloudflare.mockReturnValue(true);
    mocks.auth.mockRejectedValue(new Error("signed out"));
    mocks.owned.mockResolvedValue(null);
    mocks.ownedExact.mockResolvedValue(null);
    mocks.version.mockResolvedValue(null);
    mocks.exact.mockResolvedValue(null);
  });
  it("uses subscriber-scoped completed evidence for a signed-in user's version", async () => {
    mocks.auth.mockResolvedValue({ provider: "cloudflare", db: null, user: { id: "owner" } });
    mocks.owned.mockResolvedValue({ scan: { id: "own" } });
    expect(await (await requestScanEvidence(new Request("https://example.test")))!("publisher.extension", "1")).toMatchObject({ scan: { id: "own" } });
    expect(mocks.owned).toHaveBeenCalledWith("publisher.extension", "1", "owner", "");
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("pins explicit scan IDs and never silently substitutes the latest report", async () => {
    mocks.auth.mockResolvedValue({ provider: "cloudflare", db: null, user: { id: "owner" } });
    const read = await requestScanEvidence(new Request("https://example.test"));
    expect(await read!("publisher.extension", "1", "private-other-user")).toBeNull();
    expect(mocks.exact).toHaveBeenCalledWith("publisher.extension", "1", "private-other-user", mocks.legacy, { skipCloudflareCatalog: true, authorizedUserId: "owner", guestTrialToken: "" });
    expect(mocks.owned).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("rejects guests without a token before any lookup", async () => {
    expect(await requestScanEvidence(new Request("https://example.test"))).toBeNull();
    expect(mocks.owned).not.toHaveBeenCalled();
    expect(mocks.ownedExact).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
  });
  it("opens only a hash-bound guest-owned exact scan, not an arbitrary scan", async () => {
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=guest-cookie" } });
    const read = await requestScanEvidence(request);
    expect(read?.signedIn).toBe(false);
    mocks.ownedExact.mockResolvedValueOnce({ scan: { id: "own" } });
    expect(await read!("publisher.extension", "1", "own")).toMatchObject({ scan: { id: "own" } });
    expect(await read!("publisher.extension", "1", "other")).toBeNull();
    expect(mocks.ownedExact).toHaveBeenCalledWith("publisher.extension", "1", "own", undefined, "guest-cookie");
    expect(mocks.ownedExact).toHaveBeenCalledWith("publisher.extension", "1", "other", undefined, "guest-cookie");
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
    expect(mocks.server).not.toHaveBeenCalled();
  });
  it("does not fall back to a public release if the guest has no owned version", async () => {
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=unknown-token" } });
    const read = await requestScanEvidence(request);
    expect(await read!("publisher.extension", "1")).toBeNull();
    expect(mocks.owned).toHaveBeenCalledWith("publisher.extension", "1", undefined, "unknown-token");
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.exact).not.toHaveBeenCalled();
  });
  it("does not treat a Cloudflare guest cookie as authentication on the legacy provider", async () => {
    mocks.cloudflare.mockReturnValue(false);
    const request = new Request("https://example.test", { headers: { cookie: "gr_trial=guest-cookie" } });
    expect(await requestScanEvidence(request)).toBeNull();
  });
  it("retains the caller's RLS client for the Supabase compatibility path", async () => {
    const client = { auth: {} };
    mocks.cloudflare.mockReturnValue(false);
    mocks.auth.mockResolvedValue({ provider: "supabase", db: client, user: { id: "legacy-owner" } });
    await (await requestScanEvidence(new Request("https://example.test")))!("publisher.extension", "1");
    expect(mocks.version).toHaveBeenCalledWith("publisher.extension", "1", client);
    expect(mocks.owned).not.toHaveBeenCalled();
  });
});
