// Local only. Serve the built Abscissa pages and exercise the same edge
// handler with a disposable D1 database. No Cloudflare account is used.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { request as upstream } from "node:http";
import { createServer } from "node:https";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { tsImport } from "tsx/esm/api";

const home = process.env.AGENT_TEST_SOCKET;
if (
  !process.send ||
  !home ||
  home !== process.env.AGENT_TEST_HOME ||
  process.env.AGENT_TEST_HTTPS !== "1" ||
  process.env.AGENT_TEST_DB !== "1" ||
  process.env.AGENT_TEST_NODE_ISSUER !== "1"
)
  throw new Error("Expected the local Agent HTTPS harness");
const { websiteConfig } = await import(
  join(process.cwd(), "packages/identity/development-files.mjs")
);
const { agentRoute, accountProviders } = await tsImport(
  "../../lib/agent/edge.ts",
  import.meta.url,
);
const origin = "https://partner.example.org";
const id = process.argv[2];
const { privateKey, callback } = await websiteConfig(id);
if (callback !== origin + "/auth/agent/callback")
  throw new Error("Unexpected callback");
if (typeof agentRoute !== "function")
  throw new Error("Expected the Abscissa handler");
const mf = new Miniflare({
  // v5 stores resources at the instance level. The v4 adapter ignores d1Persist.
  ...convertV4MiniflareOptions({
    modules: true,
    script:
      "export default { fetch() { return new Response(null,{status:404}) } }",
    d1Databases: ["ABSCISSA_AGENT_DATA"],
  }),
  resourcePersistencePath: join(home, "abscissa-d1"),
});
const db = await mf.getD1Database("ABSCISSA_AGENT_DATA");
const migration = readFileSync(
  new URL("../../d1/migrations-agent/0001_agent_access.sql", import.meta.url),
  "utf8",
);
await db.batch(
  migration
    .split(";")
    .filter((sql) => sql.trim())
    .map((sql) => db.prepare(sql)),
);
const counts = await db
  .prepare(
    "SELECT (SELECT COUNT(*) FROM agent_accounts) AS accounts,(SELECT COUNT(*) FROM agent_reading_list) AS saved",
  )
  .first();
const marker = join(home, "abscissa-started");
const expected = existsSync(marker) ? 1 : 0;
if (!counts || counts.accounts !== expected || counts.saved !== expected)
  throw new Error(
    "D1 did not preserve the expected account and saved record on restart",
  );
if (!expected) writeFileSync(marker, "1");
const env = {
  AGENT_ENABLED: "1",
  AGENT_SITE_ORIGIN: origin,
  AGENT_ISSUER: "https://127.0.0.1:4310",
  AGENT_CLIENT_ID: id,
  AGENT_PKCS8: privateKey
    .export({ type: "pkcs8", format: "der" })
    .toString("base64"),
  ABSCISSA_AGENT_DATA: db,
};

const server = createServer(
  {
    cert: readFileSync(join(home, "tls.crt")),
    key: readFileSync(join(home, "tls.key")),
  },
  async (req, res) => {
    try {
      if (
        req.headers.host !== "partner.example.org" ||
        !req.url?.startsWith("/") ||
        req.url.startsWith("//")
      ) {
        res.writeHead(400).end();
        return;
      }
      const request = new Request(origin + req.url, {
        method: req.method,
        headers: req.headers,
      });
      const result = await agentRoute(request, env);
      if (req.method === "POST")
        console.log(
          "Local form response",
          result?.status,
          "origin matched",
          req.headers.origin === origin,
        );
      if (result) {
        const headers = Object.fromEntries(result.headers);
        const set = result.headers.getSetCookie();
        if (set.length) headers["set-cookie"] = set;
        res.writeHead(result.status, headers);
        res.end(Buffer.from(await result.arrayBuffer()));
        return;
      }
      // Only the local site receives page requests. No provider credentials or
      // agent cookies are needed by the public Next.js frontend.
      if (!["GET", "HEAD"].includes(req.method)) {
        res.writeHead(405).end();
        return;
      }
      const next = upstream(
        {
          hostname: "127.0.0.1",
          port: 8765,
          path: req.url,
          method: req.method,
          headers: {
            accept: req.headers.accept ?? "*/*",
            "user-agent": req.headers["user-agent"] ?? "Abscissa rehearsal",
          },
        },
        (reply) => {
          // Mirror the production Worker hint without forwarding browser cookies to Next.
          const response = accountProviders(request, env, new Response(null, { status: reply.statusCode }));
          if (response.headers.has("X-Abscissa-Agent")) {
            reply.headers["x-abscissa-agent"] = "1";
            reply.headers["cache-control"] = "private, no-store";
          }
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      next.on("error", () => res.writeHead(502).end());
      next.end();
    } catch {
      res.writeHead(500).end();
    }
  },
);
server.listen(4456, "127.0.0.1", () => process.send({ ready: true, origin }));
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  server.close();
  server.closeAllConnections();
  await mf.dispose();
  if (process.connected) process.disconnect();
}
process.once("SIGTERM", stop);
process.once("disconnect", stop);
