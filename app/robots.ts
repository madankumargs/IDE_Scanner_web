import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/api/", "/auth/", "/account", "/settings", "/reports/", "/history", "/inventory"],
    },
    sitemap: ["https://abscissa.dev/sitemap.xml", "https://abscissa.dev/sitemap-index.xml"],
    host: "https://abscissa.dev",
  };
}
