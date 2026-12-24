import { readSeoIndex, seoXmlResponse, sitemapIndexXml } from "@/lib/seoSitemaps";

export const dynamic = "force-dynamic";

export async function GET() {
  const index = await readSeoIndex();
  if (index.kind === "unavailable") return new Response("Sitemap temporarily unavailable", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
  return seoXmlResponse(sitemapIndexXml(index));
}
