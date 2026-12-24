import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { GET as indexGET } from "@/app/sitemap-index.xml/route";
import { GET as pageGET } from "@/app/sitemap-releases.xml/route";
import { sitemapPageXml } from "./seoSitemaps";

const mocks = vi.hoisted(() => ({ query: vi.fn(), notice: vi.fn() }));
vi.mock("@/lib/cloudflareRegistry", () => ({
  registryDb: () => ({ prepare: (sql: string) => ({
    all: () => mocks.query(sql, []),
    bind: (...args: unknown[]) => ({ all: () => mocks.query(sql, args) }),
  }) }),
}));
vi.mock("@/lib/cloudflarePrivate", () => ({
  privateDb: () => ({ prepare: (sql: string) => ({
    bind: (...args: unknown[]) => ({ all: () => mocks.notice(sql, args) }),
  }) }),
}));
const publication = { release_id: "release", policy_version: "policy", ruleset_version: "rules", score_schema_version: "2",
  scanner_build: "a".repeat(40), accuracy_gate_corpus_id: "corpus", accuracy_gate_corpus_version: "1", accuracy_gate_sha256: "b".repeat(64) };
const generation = "registry-current";
const source = [
  { id: "Publisher.extension", version: "1.0.0", scanId: "scan-one", artifactSha256: "c".repeat(64), registry: "vs-marketplace", lastModified: "2026-09-18T00:00:00.000Z" },
  { id: "Publisher.extension", version: "2.0.0", scanId: "scan-two", artifactSha256: "d".repeat(64), registry: "vs-marketplace" },
];
const payload = JSON.stringify(source);
const manifest = { schemaVersion: 1, entryCount: 2, publication, pages: [createHash("sha256").update(payload).digest("hex")] };
const row = { active_generation: generation, attestation_index: 0, attestation_payload: JSON.stringify(publication), seo_index: 0, seo_payload: JSON.stringify(manifest) };
const page = (gen = generation, p = "0") => pageGET(new Request(`https://abscissa.dev/sitemap-releases.xml?generation=${gen}&page=${p}`));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockImplementation((sql: string, args: unknown[]) => ({ results: sql.includes("seo-index") ? [row]
    : args[0] === "seo-page:0" && args[1] === generation ? [{ chunk_index: 0, payload }] : [] }));
  mocks.notice.mockResolvedValue({ results: [] });
});

describe("generation-bound SEO sitemap routes", () => {
  it("lists a root-level sitemap for the exact active generation; reads its page and only notice IDs", async () => {
    const index = await indexGET();
    expect(index.status).toBe(200);
    expect(await index.text()).toContain("https://abscissa.dev/sitemap-releases.xml?generation=registry-current&amp;page=0");
    const response = await page();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    const xml = await response.text();
    expect(xml).toContain("/extensions/Publisher.extension/versions/1.0.0");
    expect(xml).toContain("/extensions/Publisher.extension/versions/2.0.0");
    expect(xml).not.toContain("scan-one");
    expect(mocks.notice).toHaveBeenCalledWith(expect.stringContaining("SELECT scan_id FROM app_report_notices"), ["scan-one", "scan-two"]);
  });

  it("returns only the old bounded sitemap for absent legacy sections and no fallback for a malformed present manifest", async () => {
    mocks.query.mockResolvedValueOnce({ results: [{ ...row, seo_index: null, seo_payload: null }] });
    const old = await indexGET();
    expect(old.status).toBe(200);
    expect(await old.text()).not.toContain("sitemap-releases.xml");
    mocks.query.mockResolvedValueOnce({ results: [{ ...row, seo_payload: JSON.stringify({ ...manifest, publication: { ...publication, release_id: "other" } }) }] });
    expect((await indexGET()).status).toBe(503);
  });

  it("rejects unknown generation and invalid page; corrupted payload and missing notice reads fail closed", async () => {
    expect((await page("older")).status).toBe(404);
    expect((await page(generation, "1")).status).toBe(404);
    mocks.query.mockResolvedValueOnce({ results: [row] }).mockResolvedValueOnce({ results: [{ chunk_index: 0, payload: payload.replace("scan-one", "forged") }] });
    expect((await page()).status).toBe(503);
    mocks.notice.mockRejectedValueOnce(new Error("D1 unavailable"));
    expect((await page()).status).toBe(503);
  });

  it("removes dynamically corrected reports and future invented lastmod dates", async () => {
    mocks.notice.mockResolvedValueOnce({ results: [{ scan_id: "scan-one" }] });
    const xml = await (await page()).text();
    expect(xml).not.toContain("/versions/1.0.0");
    expect(xml).toContain("/versions/2.0.0");
    expect(sitemapPageXml([{ ...source[0], lastModified: "2099-01-01T00:00:00.000Z" }])).not.toContain("lastmod");
  });
});
