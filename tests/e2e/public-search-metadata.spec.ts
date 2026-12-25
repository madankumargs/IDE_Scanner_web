import { expect, test } from "@playwright/test";

test("publishes exact-release metadata and rejects missing release URLs", async ({ request }) => {
  const profile = "/extensions/github.codespaces/versions/1.18.16";
  const release = await request.get(profile, { headers: { "user-agent": "Googlebot" } });
  expect(release.status()).toBe(200);
  const html = await release.text();
  expect(html).toContain("GitHub Codespaces 1.18.16 security review");
  expect(html).toContain('rel="canonical" href="https://abscissa.dev/extensions/GitHub.codespaces/versions/1.18.16"');
  if (html.includes('The current assessment status could not be verified.')) {
    expect(html).toContain('name="robots" content="noindex');
    expect(html).toContain('Incomplete');
  } else {
    expect(html).not.toContain('name="robots" content="noindex');
  }

  const missing = await request.get("/extensions/GitHub.codespaces/versions/9999.99.99");
  expect(missing.status()).toBe(404);
});

test("compare and monitor have a primary heading in the initial HTML", async ({ request }) => {
  const [compare, monitor] = await Promise.all([request.get("/compare"), request.get("/monitor")]);
  expect(compare.status()).toBe(200);
  expect(monitor.status()).toBe(200);
  expect(await compare.text()).toMatch(/<h1[^>]*>What changed in this extension update\?/);
  expect(await monitor.text()).toMatch(/<h1[^>]*>VS Code extension release monitoring/);
});

test("legacy sitemap index advertises the root sitemap without inventing release pages", async ({ request }) => {
  const index = await request.get("/sitemap-index.xml");
  expect(index.status()).toBe(200);
  expect(index.headers()["content-type"]).toContain("application/xml");
  const xml = await index.text();
  expect(xml).toContain("<sitemapindex");
  expect(xml).toContain("https://abscissa.dev/sitemap.xml");
  expect(xml).not.toContain("sitemap-releases.xml");
  const robots = await request.get("/robots.txt");
  expect(await robots.text()).toContain("Sitemap: https://abscissa.dev/sitemap-index.xml");
  const invalid = await request.get("/sitemap-releases.xml?generation=bogus&page=0");
  expect(invalid.status()).toBe(404);
});
