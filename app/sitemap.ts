import type { MetadataRoute } from "next";
import { seoGuides } from "@/lib/seoGuides";
import { researchArticles } from "@/lib/research";
import { extensionProfileIds, getDiscoverablePublicReleases } from "@/lib/publicReleaseDiscovery";

import { readSeoIndex } from "@/lib/seoSitemaps";

const BASE_URL = "https://abscissa.dev";

// Read the current public inventory at request time on the Worker.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const index = await readSeoIndex();
  const releases = index.kind === "legacy" ? await getDiscoverablePublicReleases().catch(() => []) : [];
  const staticRoutes: Array<[string, number, MetadataRoute.Sitemap[number]["changeFrequency"]]> = [
    ["/", 1, "weekly"],
    ["/pricing", 0.9, "weekly"],
    ["/registry", 0.9, "daily"],
    ["/detections", 0.7, "weekly"],
    ["/vscode-extension-security", 0.9, "weekly"],
    ["/vsix-audit", 0.8, "monthly"],
    ["/ide", 0.9, "weekly"],
    ["/docs/mcp", 0.8, "monthly"],
    ["/llms.txt", 0.6, "monthly"],
    ["/llms-full.txt", 0.6, "monthly"],
    ["/cli", 0.8, "weekly"],
    ["/analyze", 0.8, "weekly"],
    ["/monitor", 0.7, "weekly"],
    ["/benchmark", 0.7, "monthly"],
    ["/security", 0.7, "monthly"],
    ["/about", 0.6, "monthly"],
    ["/research", 0.7, "weekly"],
    ["/guides", 0.7, "monthly"],
    ["/solutions/developers", 0.8, "monthly"],
    ["/solutions/engineering-teams", 0.8, "monthly"],
    ["/solutions/security-teams", 0.8, "monthly"],
    ["/solutions/ai-agent-security", 0.8, "monthly"],
    ["/terms", 0.4, "yearly"],
    ["/privacy", 0.4, "yearly"],
    ["/contact", 0.5, "monthly"],
    ["/faq", 0.6, "monthly"],
    ["/changelog", 0.5, "weekly"],
    ["/integrations", 0.6, "monthly"],
    ["/demos", 0.6, "monthly"],
    ["/compare", 0.6, "monthly"],
    ["/design-partners", 0.5, "monthly"],
    ["/scoring", 0.7, "monthly"],
    ["/metrics", 0.7, "weekly"],
  ];

  return [
    ...staticRoutes.map(([path, priority, changeFrequency]) => ({
      url: `${BASE_URL}${path}`,
      changeFrequency,
      priority,
    })),
    ...extensionProfileIds.map(id => ({
      url: `${BASE_URL}/extensions/${encodeURIComponent(id)}`,
    })),
    ...releases.map(({ path, lastModified }) => ({
      url: `${BASE_URL}${path}`,
      ...(lastModified ? { lastModified } : {}),
    })),
    ...seoGuides.map(({ slug }) => ({
      url: `${BASE_URL}/guides/${slug}`,
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    ...researchArticles.map(({ slug }) => ({
      url: `${BASE_URL}/research/${slug}`,
      changeFrequency: "yearly" as const,
      priority: 0.5,
    })),
  ];
}
