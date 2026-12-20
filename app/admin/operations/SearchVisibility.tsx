import { adminPageLink } from "@/lib/admin/domains";
import Link from "next/link";
import { getPublicInventory } from "@/lib/productData";
import sitemap from "@/app/sitemap";

export default async function SearchVisibility() {
  const [inventory, sitemapEntries] = await Promise.all([
    getPublicInventory(1).catch(() => null),
    sitemap(),
  ]);
  const latest = inventory?.totals.lastScannedAt || inventory?.lastSuccessfulRefresh;
  const available = inventory && inventory.availability !== "unavailable";

  return <>
    <section className="adminMetrics" aria-label="Search publication status">
      <article><span>Sitemap URLs</span><strong>{sitemapEntries.length}</strong><small>Listed in the public sitemap</small></article>
      <article><span>Published releases</span><strong>{available ? inventory.totals.releases.toLocaleString("en-IN") : "Unavailable"}</strong><small>Current public scan inventory</small></article>
      <article><span>Latest completed public scan</span><strong>{latest ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(latest)) : "Unavailable"}</strong><small>{available ? "Publication data · UTC" : "Last known scan date · UTC"}</small></article>
    </section>
    <section className="adminPanel">
      <header className="adminPanelHead"><h2>Search and acquisition</h2></header>
      <ul>
        <li><a href="https://search.google.com/search-console?resource_id=sc-domain%3Aabscissa.dev">Open the Abscissa Search Console property</a></li>
        <li><a href="https://abscissa.dev/sitemap.xml">View the public sitemap</a></li>
        <li><a href="https://analytics.google.com/analytics/web/">Open Google Analytics</a></li>
        <li><Link href={adminPageLink("operations/funnel")}>Review the GuardRails conversion funnel</Link></li>
      </ul>
      <p>Google indexing, queries and clicks are available in Search Console. This dashboard reads the GuardRails publication and sitemap.</p>
    </section>
  </>;
}
