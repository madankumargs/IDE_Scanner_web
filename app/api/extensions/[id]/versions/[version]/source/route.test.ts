import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), read: vi.fn(), cloudflare: vi.fn(), preview: vi.fn() }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: mocks.cloudflare, getCloudflareSourcePreview: mocks.preview }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/requestScanEvidence", () => ({ requestScanEvidence: async () => mocks.read }));
import { GET } from "./route";

const digest = "a".repeat(64);
const context = { params: Promise.resolve({ id: "neuralgeeks.cody", version: "0.2.2" }) };
const request = (scan = "") => new Request("http://localhost/api/extensions/neuralgeeks.cody/versions/0.2.2/source?path=README.md" + (scan ? "&scan=" + scan : ""));

describe("artifact source preview", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.cloudflare.mockReturnValue(false);
    mocks.read.mockResolvedValue({ scan: { id: "scan-1", artifact_sha256: digest } });
  });

  it("does not touch source preview storage when public/guest/subscriber ACL denies the exact scan", async () => {
    mocks.cloudflare.mockReturnValue(true);
    mocks.read.mockResolvedValue(null);
    expect((await GET(request("private-other"), context)).status).toBe(404);
    expect(mocks.read).toHaveBeenCalledWith("neuralgeeks.cody", "0.2.2", "private-other");
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("pins a version-only request to the authorized exact scan and digest", async () => {
    mocks.cloudflare.mockReturnValue(true);
    mocks.preview.mockResolvedValue({ content: "# exact", content_sha256: digest });
    expect((await GET(request(), context)).status).toBe(200);
    expect(mocks.preview).toHaveBeenCalledExactlyOnceWith("neuralgeeks.cody", "0.2.2", "scan-1", "README.md", digest);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("refuses mismatched scan IDs or unverifiable artifact digests before fetching preview bytes", async () => {
    mocks.cloudflare.mockReturnValue(true);
    expect((await GET(request("wrong"), context)).status).toBe(404);
    mocks.read.mockResolvedValue({ scan: { id: "scan-1" } });
    expect((await GET(request("scan-1"), context)).status).toBe(404);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("uses the request-bound database client so a signed-in owner can read a private report README", async () => {
    const scan = { maybeSingle: vi.fn().mockResolvedValue({ data: { id: "scan-1", canonical_report: {} } }) };
    const preview = { maybeSingle: vi.fn().mockResolvedValue({ data: { content: "# Cody", content_sha256: "hash", byte_length: 6, truncated: false } }) };
    mocks.from.mockImplementation((table: string) => table === "scans"
      ? { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => scan }) }) }) }) }
      : { select: () => ({ eq: () => ({ eq: () => preview }) }) });

    const response = await GET(new Request("http://localhost/api/extensions/neuralgeeks.cody/versions/0.2.2/source?path=README.md&scan=scan-1"), { params: Promise.resolve({ id: "neuralgeeks.cody", version: "0.2.2" }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ path: "README.md", content: "# Cody" });
    expect(mocks.from).toHaveBeenCalledWith("scans");
    expect(mocks.from).toHaveBeenCalledWith("artifact_file_previews");
  });
});
