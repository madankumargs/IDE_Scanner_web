import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Serve the unchanged attested snapshot outside Next's SSR event loop. A
// self-fetch through the app server can time out while it compiles a route.
const snapshot = fileURLToPath(new URL("../public/registry-snapshot.json", import.meta.url));
const fixture = JSON.parse(readFileSync(snapshot, "utf8"));
const { catalog, inventory } = fixture;
const guest = { ...catalog.find(item => item.id === "GitHub.copilot"), id: "e2e.guest-scan",
  display_name: "Guest Scan Test Fixture", publisher: "E2E", latest_version: "1.0.0", latest_scan: null };
// Local-only two-version fixture: deliberately synthetic evidence, never added
// to the real snapshot/published cohort. This tests public compare and export.
const compareId = "e2e.compare-fixture";
const compareExtension = { ...guest, id: compareId, name: "compare-fixture", display_name: "Compare Test Fixture", latest_version: "2.0.0", registry: "vs-marketplace" };
const compareScans = ["1.0.0", "2.0.0"].map((version, index) => ({
  version, scan: {
    id: "e2e-published-v" + (index + 1), extension_id: compareId, version,
    artifact_sha256: String(index + 1).repeat(64), analysis_status: "complete",
    decision: index ? "review" : "allow", severity: index ? "MEDIUM" : "INFO",
    coverage_percent: 100, created_at: "2026-09-30T00:00:00.000Z",
  },
  findings: index ? [{ rule_id: "fixture-added-rule", title: "Added fixture rule", severity: "MEDIUM", file_refs: ["index.js"] }] : [],
  files: [{ path: "index.js", sha256: String(index + 1).repeat(64), size_bytes: 10 }],
  dependencies: [],
}));
fixture.products[compareId] = {
  extension: compareExtension, versions: compareScans.map((r, i) => ({ version: r.version, extension_id: compareId, is_latest: i === 1, latest_scan_id: r.scan.id })),
  scans: compareScans,
};
const fixtureBody = JSON.stringify(fixture);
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
  response.setHeader("Content-Type", "application/json");
  response.end(fixtureBody);
}).listen(8766, "127.0.0.1");
