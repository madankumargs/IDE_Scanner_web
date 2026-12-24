import { readSeoPage, seoXmlResponse, sitemapPageXml } from "@/lib/seoSitemaps";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const generation = query.get("generation") || "";
  const page = query.get("page") || "";
  if (query.size !== 2 || !/^[a-z0-9_-]{1,160}$/i.test(generation) || !/^(0|[1-9][0-9]{0,2})$/.test(page)) return new Response(null, { status: 404 });
  const result = await readSeoPage(generation, Number(page));
  if (result.kind === "unavailable") return new Response("Sitemap temporarily unavailable", { status: 503, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
  if (result.kind !== "ready") return new Response(null, { status: 404 });
  return seoXmlResponse(sitemapPageXml(result.rows));
}
