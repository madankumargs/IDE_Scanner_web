import { createServer } from "node:http";
import { createReadStream, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Serve the unchanged attested snapshot outside Next's SSR event loop. A
// self-fetch through the app server can time out while it compiles a route.
const snapshot = fileURLToPath(new URL("../public/registry-snapshot.json", import.meta.url));
const { catalog, inventory } = JSON.parse(readFileSync(snapshot, "utf8"));
const guest = { ...catalog.find(item => item.id === "GitHub.copilot"), id: "e2e.guest-scan",
  display_name: "Guest Scan Test Fixture", publisher: "E2E", latest_version: "1.0.0", latest_scan: null };
createServer((request, response) => {
  if (request.url === "/health") { response.writeHead(200); response.end("ready"); return; }
  // Only the local Playwright provider recognizes the synthetic report reader.
  if (request.method === "GET" && request.url === "/auth/v1/user" &&
      request.headers.authorization === "Bearer fixture-report-reader") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: "fixture-reader", email: "reader@example.test" }));
    return;
  }
  if (request.url === "/summary.json") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ inventory, catalog: [...catalog, guest].map(item => ({ ...item, latest_scan: null })) }));
    return;
  }
  if (request.method !== "GET" || request.url !== "/registry-snapshot.json") { response.writeHead(404); response.end(); return; }
  const stream = createReadStream(snapshot);
  stream.once("error", () => { if (!response.headersSent) response.writeHead(500); response.end(); });
  response.setHeader("Content-Type", "application/json");
  stream.pipe(response);
}).listen(8766, "127.0.0.1");
