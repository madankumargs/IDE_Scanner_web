import app from "./worker";

// Exercise the real account and workspace pages without production bindings.
// The separate GitHub-gated testui Worker remains private.
const betaWorker = {
  async fetch(...args: Parameters<typeof app.fetch>) {
    const [request, env] = args;
    const {origin, pathname} = new URL(request.url);
    if (origin !== "https://agent-pilot.abscissa.dev") return new Response(null, {status:404});
    const asset = pathname.startsWith("/_next/static/") || /\.(woff2?|svg|ico|png|webp)$/.test(pathname);
    const page = ["/","/account","/workspace","/registry","/privacy","/terms","/research","/api/auth/session"].includes(pathname) || pathname.startsWith("/research/");
    if (!pathname.startsWith("/auth/agent/") && (!(page || asset) || !["HEAD","GET"].includes(request.method)))
      return new Response(null, {status:404});
    const response = asset && !pathname.startsWith("/api/")
      ? await (env.ASSETS as {fetch(req: Request): Promise<Response>}).fetch(request)
      : await app.fetch(...args);
    const result = new Response(response.body, response);
    result.headers.set("X-Robots-Tag","noindex, nofollow");
    if (!asset) result.headers.set("Cache-Control","private, no-store");
    return result;
  }
};
export default betaWorker;
