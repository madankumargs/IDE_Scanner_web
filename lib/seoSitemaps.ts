import { registryDb } from "@/lib/cloudflareRegistry";
import { privateDb } from "@/lib/cloudflarePrivate";
import { publishedReportCorrection } from "@/lib/publishedReportCorrections";
import { SEO_PAGE_SIZE, SEO_MAX_BYTES, parseSeoManifest, parseSeoPage, seoPageKey, publicReleasePath } from "@/lib/seoPublication.mjs";
import { compactRegistryPublicationHeader, MAX_REGISTRY_PUBLICATION_HEADER_BYTES } from "@/lib/registryPublicationHeader.mjs";

const origin = "https://abscissa.dev";
const generationPattern = /^[a-z0-9_-]{1,160}$/i;
type SeoManifest = { entryCount: number; pages: string[] };
export type SeoIndex = { kind: "legacy" | "unavailable" } | { kind: "ready"; generation: string; manifest: SeoManifest };
type IndexRow = { active_generation: string; attestation_index: number | null; attestation_payload: string | null; seo_index: number | null; seo_payload: string | null };
type PageRow = { chunk_index: number; payload: string };

export async function readSeoIndex(): Promise<SeoIndex> {
  const db = registryDb();
  if (!db) return { kind: "legacy" };
  try {
    // One read, with header and SEO manifest from the *same* active generation.
    const { results } = await db.prepare(`
      SELECT s.publication_id AS active_generation,
        a.chunk_index AS attestation_index,CASE WHEN length(CAST(a.payload AS BLOB))<=8192 THEN a.payload END AS attestation_payload,
        m.chunk_index AS seo_index,CASE WHEN length(CAST(m.payload AS BLOB))<=80000 THEN m.payload END AS seo_payload
      FROM registry_publication_state s
      LEFT JOIN registry_section_chunks_v2 a ON a.publication_id=s.publication_id AND a.section='publication'
      LEFT JOIN registry_section_chunks_v2 m ON m.publication_id=s.publication_id AND m.section='seo-index'
      WHERE s.state_key='active'
      LIMIT 2
    `).all<IndexRow>();
    if (!results.length) return { kind: "legacy" };
    if (results.length !== 1) return { kind: "unavailable" };
    const row = results[0];
    if (row.seo_index === null && row.seo_payload === null) {
      if (row.attestation_index === null && row.attestation_payload === null) return { kind: "legacy" };
      if (row.attestation_index !== 0 || typeof row.attestation_payload !== "string"
        || new TextEncoder().encode(row.attestation_payload).length > MAX_REGISTRY_PUBLICATION_HEADER_BYTES
        || !compactRegistryPublicationHeader(JSON.parse(row.attestation_payload))) return { kind: "unavailable" };
      return { kind: "legacy" };
    }
    if (!generationPattern.test(row.active_generation) || row.attestation_index !== 0 || row.seo_index !== 0) return { kind: "unavailable" };
    const manifest = parseSeoManifest(row.seo_payload, row.attestation_payload) as SeoManifest | null;
    return manifest ? { kind: "ready", generation: row.active_generation, manifest } : { kind: "unavailable" };
  } catch (error) {
    if (/no such table: (?:main\.)?registry_publication_state\b/i.test(String(error))) return { kind: "legacy" };
    return { kind: "unavailable" };
  }
}

type SeoRow = { id: string; version: string; scanId: string; artifactSha256: string; registry: string; lastModified?: string };

async function pageRows(index: Extract<SeoIndex, { kind: "ready" }>, page: number): Promise<SeoRow[] | null> {
  if (!Number.isInteger(page) || page < 0 || page >= index.manifest.pages.length) return null;
  const db = registryDb();
  if (!db) return null;
  // Bind the exact index generation while requiring it to stay active. Old
  // crawler links cannot substitute a different generation's page.
  const { results } = await db.prepare(`
    SELECT c.chunk_index,CASE WHEN length(CAST(c.payload AS BLOB))<=80000 THEN c.payload END AS payload FROM registry_publication_state s
    JOIN registry_section_chunks_v2 c ON c.publication_id=s.publication_id AND c.section=?
    WHERE s.state_key='active' AND s.publication_id=? ORDER BY c.chunk_index LIMIT 2
  `).bind(seoPageKey(page), index.generation).all<PageRow>();
  if (results.length !== 1 || results[0].chunk_index !== 0) return null;
  const payload = results[0].payload;
  if (typeof payload !== "string" || payload.length > SEO_MAX_BYTES) return null;
  const binary = new TextEncoder().encode(payload);
  if (binary.length > SEO_MAX_BYTES) return null;
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", binary)), b => b.toString(16).padStart(2, "0")).join("");
  if (digest !== index.manifest.pages[page]) return null;
  return parseSeoPage(payload, Math.min(SEO_PAGE_SIZE, index.manifest.entryCount - page * SEO_PAGE_SIZE)) as SeoRow[] | null;
}

export async function readSeoPage(generation: string, page: number): Promise<{ kind: "missing" | "unavailable" } | { kind: "ready"; rows: SeoRow[] }> {
  try {
    const index = await readSeoIndex();
    if (index.kind === "unavailable") return { kind: "unavailable" };
    if (index.kind !== "ready" || index.generation !== generation) return { kind: "missing" };
    if (!Number.isInteger(page) || page < 0 || page >= index.manifest.pages.length) return { kind: "missing" };
    const rows = await pageRows(index, page);
    if (!rows) return { kind: "unavailable" };
    // Notices can change independently of the publication. Check only
    // public report IDs on this bounded page; do not load any report or
    // customer metadata. Unknown notice state fails closed (503, retry).
    const ids = [...new Set(rows.map(row => row.scanId))];
    const notices = await privateDb().prepare(`SELECT scan_id FROM app_report_notices
      WHERE scan_id IN (${ids.map(() => "?").join(",")}) AND state<>'resolved'`).bind(...ids).all<{ scan_id: string }>();
    const denied = new Set(notices.results.map(row => row.scan_id));
    return { kind: "ready", rows: rows.filter(row => !denied.has(row.scanId) && !publishedReportCorrection(row.scanId)) };
  } catch { return { kind: "unavailable" }; }
}

function xmlEscape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
const namespace = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';

export function sitemapIndexXml(index: SeoIndex) {
  const locations = [origin + "/sitemap.xml"];
  if (index.kind === "ready") {
    for (let page = 0; page < index.manifest.pages.length; page++) locations.push(`${origin}/sitemap-releases.xml?generation=${encodeURIComponent(index.generation)}&page=${page}`);
  }
  return declaration + "<sitemapindex " + namespace + ">" + locations.map(location => "<sitemap><loc>" + xmlEscape(location) + "</loc></sitemap>").join("") + "</sitemapindex>";
}

export function sitemapPageXml(rows: SeoRow[], now = Date.now()) {
  return declaration + "<urlset " + namespace + ">" + rows.map(row => "<url><loc>" + xmlEscape(origin + publicReleasePath(row.id, row.version)) + "</loc>"
    + (row.lastModified && Date.parse(row.lastModified) <= now ? "<lastmod>" + xmlEscape(row.lastModified) + "</lastmod>" : "") + "</url>").join("") + "</urlset>";
}
export function seoXmlResponse(xml: string) {
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=60, s-maxage=300" } });
}
