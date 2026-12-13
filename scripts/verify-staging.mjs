const origin = "https://testui.abscissa.dev";

// Do not give CI an owner session. Check the signed-out boundary and OAuth
// destination live. The authenticated app is exercised against local fixtures.
export async function verifyStaging(env, request = fetch) {
  const { GITHUB_SHA: sha, STAGING_GITHUB_CLIENT_ID: client } = env;
  if (!sha || !client) throw new Error("Missing staging revision or client ID");
  for (const path of ["/", "/registry", "/admin", "/api/auth/session", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/api/auth/github?next=%2Fadmin"]) {
    const response = await request(origin + path, {redirect:"manual", signal:AbortSignal.timeout(15000)});
    if (response.headers.get("x-abscissa-revision") !== sha ||
        !response.headers.get("x-robots-tag")?.includes("noindex") ||
        !response.headers.get("cache-control")?.includes("no-store")) {
      throw new Error("Wrong staging revision or missing privacy headers at " + path);
    }
    if (path.startsWith("/api/auth/github")) {
      const dest = new URL(response.headers.get("location") || "/", origin);
      if (![302,303,307].includes(response.status) || dest.origin !== "https://github.com" ||
          dest.pathname !== "/login/oauth/authorize" || dest.searchParams.get("client_id") !== client ||
          dest.searchParams.get("redirect_uri") !== origin + "/api/auth/callback/github") {
        throw new Error("Incorrect staging GitHub sign-in");
      }
    } else if (path === "/sitemap.xml") {
      if (response.status !== 404) throw new Error("Unexpected staging sitemap");
    } else if (path === "/robots.txt") {
      const robots = (await response.text()).replaceAll("\r\n", "\n");
      if (!response.ok || !robots.includes("User-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /") ||
          !robots.includes("User-agent: *\nDisallow: /")) throw new Error("Check staging robots");
    } else if (response.status !== 401 || !(await response.text()).includes("Private staging")) {
      throw new Error("Missing staging sign-in at " + path);
    }
  }
}
if (import.meta.main) await verifyStaging(process.env);
