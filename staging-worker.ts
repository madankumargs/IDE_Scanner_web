import app from "./worker";
import { stagingSession, stagingSignIn } from "./lib/stagingAccess";

// Deployed only to the isolated test hostname. Run before static assets too.
const stagingWorker = {
  async fetch(...args: Parameters<typeof app.fetch>): Promise<Response> {
    const [request, env] = args;
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.hostname !== "testui.abscissa.dev") return new Response(null, { status: 404 });
    const oauth = request.method === "GET" && (path === "/api/auth/github" || path === "/api/auth/callback/github");
    let response: Response;
    if (path === "/robots.txt") {
      // Cloudflare adds a wildcard Allow before the origin rules on this zone.
      // Give the major search crawlers an unambiguous, dedicated group.
      response = new Response("User-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nDisallow: /\n");
    } else if (path === "/sitemap.xml") {
      response = new Response(null, { status: 404 });
    } else if (oauth) {
      response = await app.fetch(...args);
    } else if (!await stagingSession(request, env.ABSCISSA_SCAN_DATA, env.ABSCISSA_ADMIN_USER_IDS, env.STAGING_REVIEWER_GITHUB_IDS)) {
      response = stagingSignIn(url);
    } else if (path.startsWith("/_next/static/") || /\.(?:css|js|png|svg|jpe?g|ico|webp|avif|woff2?|mp4|webm|txt)$/i.test(path) && !path.startsWith("/api/")) {
      response = await (env.ASSETS as { fetch(req: Request): Promise<Response> }).fetch(request);
      if (response.status === 404) response = await app.fetch(...args);
    } else {
      response = await app.fetch(...args);
    }
    const result = new Response(response.body, response);
    result.headers.set("Cache-Control", "private, no-store");
    result.headers.set("X-Robots-Tag", "noindex, nofollow");
    result.headers.set("X-Abscissa-Revision", String(env.STAGING_REVISION));
    return result;
  },
};

export default stagingWorker;
