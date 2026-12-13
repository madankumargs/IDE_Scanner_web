const origin = "https://testui.abscissa.dev";

export async function verifyStaging(env, request = fetch) {
  const { GITHUB_SHA: sha, CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  if (!sha || !id || !secret) throw new Error("Staging revision and Access service credentials required");
  const check = async (path, headers = {}) => request(origin + path, {
    headers, redirect: "manual", signal: AbortSignal.timeout(15000),
  });
  const guest = await check("/");
  if (![302, 303, 401, 403].includes(guest.status) || guest.headers.has("x-abscissa-revision")) {
    throw new Error("The staging origin must be private");
  }
  for (const path of ["/", "/registry", "/admin", "/robots.txt", "/sitemap.xml"]) {
    const response = await check(path, {
      "CF-Access-Client-Id": id,
      "CF-Access-Client-Secret": secret,
    });
    if (response.headers.get("x-abscissa-revision") !== sha ||
        !response.headers.get("x-robots-tag")?.includes("noindex")) {
      throw new Error("Wrong staging revision or missing noindex at " + path);
    }
    if (path === "/admin") {
      const dest = new URL(response.headers.get("location") || "/", origin);
      if (![302, 303, 307].includes(response.status) || dest.origin !== origin ||
          dest.pathname !== "/account" || dest.searchParams.get("next") !== "/admin") {
        throw new Error("Expected a same-host admin sign-in redirect");
      }
    } else if (path === "/sitemap.xml") {
      if (response.status !== 404) throw new Error("Unexpected staging sitemap");
    } else if (path === "/robots.txt") {
      if (!response.ok || !(await response.text()).includes("Disallow: /")) throw new Error("Check staging robots");
    } else if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/html") ||
               !(await response.text()).includes("STAGING")) {
      throw new Error("Missing staging UI at " + path);
    }
  }
}
if (import.meta.main) await verifyStaging(process.env);
