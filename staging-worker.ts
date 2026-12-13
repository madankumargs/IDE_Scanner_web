import app from "./worker";

// Deploy the real app, including /admin, without exporting its cron handler.
const stagingWorker = {
  async fetch(...args: Parameters<typeof app.fetch>): Promise<Response> {
    const [request, env] = args;
    const url = new URL(request.url);
    if (url.hostname !== "testui.abscissa.dev") return new Response(null, { status: 404 });
    let response: Response;
    if (url.pathname === "/robots.txt") {
      response = new Response("User-agent: *\nDisallow: /\n");
    } else if (url.pathname === "/sitemap.xml") {
      response = new Response(null, { status: 404 });
    } else {
      response = await app.fetch(...args);
    }
    const result = new Response(response.body, response);
    result.headers.set("X-Robots-Tag", "noindex, nofollow");
    result.headers.set("X-Abscissa-Revision", String(env.STAGING_REVISION));
    return result;
  },
};

export default stagingWorker;
