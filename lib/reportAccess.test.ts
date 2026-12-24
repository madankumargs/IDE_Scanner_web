import { GET as jobStatus } from "@/app/api/scans/[id]/route";
import { GET as jobHistory } from "@/app/api/scans/history/route";
import { GET as jobReport } from "@/app/api/scans/[id]/report/route";
import { beforeEach, expect, it, vi } from "vitest";
import { GET as version } from "@/app/api/extensions/[id]/versions/[version]/route";
import { GET as exact } from "@/app/api/extensions/[id]/versions/[version]/scans/[scanId]/route";
import { GET as exportVersion } from "@/app/api/extensions/[id]/versions/[version]/export/route";
import { GET as exportExact } from "@/app/api/extensions/[id]/versions/[version]/scans/[scanId]/export/route";
import { GET as compare } from "@/app/api/extensions/[id]/compare/route";
import { GET as source } from "@/app/api/extensions/[id]/versions/[version]/source/route";
import Page from "@/app/extensions/[id]/versions/[version]/scans/[scanId]/page";
import { safeNext } from "@/lib/cloudflarePrivate";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), load: vi.fn(), catalog: vi.fn(), db: vi.fn(), admin: vi.fn(), list: vi.fn(), summary: vi.fn(), published: vi.fn(),
}));
vi.mock("@/lib/agentReports", () => ({ readAgentReport: mocks.load, listAgentReportJobs: mocks.list, agentReportToJob: (report: unknown) => report }));
vi.mock("@/lib/admin/access", () => ({ isAdminUser: mocks.admin }));
vi.mock("@/lib/auth", () => ({ authenticated: mocks.auth }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); }, notFound: () => { throw new Error("404"); } }));
vi.mock("@/app/PublicSecuritySummary", () => ({ default: () => null }));
vi.mock("@/app/ExtensionDossier", () => ({ default: () => null }));
vi.mock("@/app/ReportNoticeBanner", () => ({ default: () => null }));
vi.mock("@/lib/cloudflareDeepScan", () => ({
  cloudflarePrivateAvailable: () => false, getCloudflareSourcePreview: mocks.load,
}));
vi.mock("@/lib/productData", () => ({
  getVersionScanProduct: mocks.load, getVersionProduct: mocks.load, getExtensionProduct: mocks.catalog, getPublicVersionSummary: mocks.summary, getPublishedVersionScanProduct: mocks.published,
}));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: mocks.db }));

const context = {
  params: Promise.resolve({ id: "p.ext", version: "1.0", scanId: "scan-7" }),
  searchParams: Promise.resolve({ tab: "files", path: ["a/b", "a+b"] }),
};
const destination = "/extensions/p.ext/versions/1.0/scans/scan-7?tab=files&path=a%2Fb&path=a%2Bb";
const request = new Request("https://example.org/?from=1.0&to=2.0&path=index.js&scan=scan-7");
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockRejectedValue(new Error("signed out"));
  mocks.db.mockResolvedValue({ from: mocks.load });
  mocks.summary.mockResolvedValue(null);
  mocks.published.mockResolvedValue(null);
  mocks.admin.mockReturnValue(false);
  mocks.list.mockResolvedValue([]);
});

it.each(Object.entries({ jobReport, jobStatus }))(
  "%s denies anonymous unowned legacy access before reading evidence", async (_, get) => {
    const response = await get(request, context);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  },
);
it.each(Object.entries({ version, exact, exportVersion, exportExact, source }))(
  "%s denies an unpublished private report to a signed-out visitor", async (_, get) => {
    const response = await get(request, context);
    expect(mocks.published).toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  },
);
it("opens exact published evidence, export and two-version comparison without login", async () => {
  const report = (v: string, id: string) => ({
    scan: { id, extension_id: "p.ext", version: v, analysis_status: "complete", artifact_sha256: "a".repeat(64), decision: "allow" },
    findings: [], files: [], dependencies: [],
  });
  mocks.published.mockImplementation(async (_extension: string, v: string, scanId?: string) =>
    report(v, scanId || "public-" + v));
  expect((await exact(request, context)).status).toBe(200);
  const download = await exportExact(request, context);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-disposition")).toContain("scan-7");
  const comparison = await compare(request, context);
  expect(await comparison.json()).toMatchObject({ comparable: true });
  expect(mocks.load).not.toHaveBeenCalled();
});

it("redirects to the exact report before loading protected scan data", async () => {
  await expect(Page(context)).rejects.toThrow("/account?next=" + encodeURIComponent(destination));
  expect(mocks.catalog).not.toHaveBeenCalled();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("looks up the signed-in page by exact identity and fails closed for inaccessible scans", async () => {
  const db = {};
  mocks.auth.mockResolvedValue({ provider: "supabase", db, user: { id: "user" } });
  mocks.catalog.mockResolvedValue({ extension: {}, versions: [] });
  mocks.load.mockResolvedValue(null);
  await expect(Page(context)).rejects.toThrow("404");
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith("p.ext", "1.0", "scan-7", db, expect.objectContaining({ skipCloudflareCatalog: true }));
  expect(mocks.catalog).not.toHaveBeenCalled();
});

it("uses the authenticated client and exact scan, including for missing reports", async () => {
  const db = {};
  mocks.auth.mockResolvedValue({ provider: "supabase", db, user: { id: "user" } });
  mocks.load.mockResolvedValueOnce({ scan: { id: "scan-7" } });
  expect((await exact(request, context)).status).toBe(200);
  expect(mocks.load).toHaveBeenCalledWith("p.ext", "1.0", "scan-7", db, expect.objectContaining({ skipCloudflareCatalog: true }));
  expect((await exact(request, context)).status).toBe(404);
});

it("keeps local report destinations", () => expect(safeNext(destination)).toBe(destination));
it.each(["//evil.test", "/\\evil.test", "/\n/evil.test", "https://evil.test", "/%2fevil.test", "/%5cevil.test", "/../..//evil.test", "/%zz"])(
  "rejects unsafe destinations %j", value => expect(safeNext(value)).toBe("/workspace"),
);

it("the public version page only calls the summary projection", async () => {
  const { default: Summary, revalidate } = await import("@/app/extensions/[id]/versions/[version]/page");
  expect(revalidate).toBe(300);
  await expect(Summary(context)).rejects.toThrow("404");
  expect(mocks.catalog).not.toHaveBeenCalled();
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.auth).not.toHaveBeenCalled();
});

it("signed-in non-owners cannot fetch legacy job reports, status or history", async () => {
  mocks.auth.mockResolvedValue({ user: { id: "ordinary-user" } });
  const legacy = { params: Promise.resolve({ id: "agent-123" }) };
  expect((await jobReport(request, legacy)).status).toBe(404);
  expect((await jobStatus(request, legacy)).status).toBe(404);
  expect((await jobHistory(request)).status).toBe(404);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.list).not.toHaveBeenCalled();
});

it("configured owners can read legacy agent reports with private caching", async () => {
  mocks.auth.mockResolvedValue({ user: { id: "bootstrap-owner" } });
  mocks.admin.mockReturnValue(true);
  mocks.load.mockResolvedValue({ report: { summary: "owner-only" } });
  const response = await jobReport(request, { params: Promise.resolve({ id: "agent-123" }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ summary: "owner-only" });
  expect(mocks.admin).toHaveBeenCalledWith("bootstrap-owner");
});

it("metadata reads only the public projection", async () => {
  const { generateMetadata } = await import("@/app/extensions/[id]/versions/[version]/scans/[scanId]/page");
  await generateMetadata(context);
  expect(mocks.summary).toHaveBeenCalledWith("p.ext", "1.0");
  expect(mocks.catalog).not.toHaveBeenCalled();
  expect(mocks.load).not.toHaveBeenCalled();
});
