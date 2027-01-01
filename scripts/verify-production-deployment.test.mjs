import assert from "node:assert/strict";
import { test } from "vitest";
import { verifyProductionDeployment as verifyProductionDeploymentImpl } from "./verify-production-deployment.mjs";

function response(body, init = {}) { return new Response(body, init); }

const securityHeaders = {
  "Content-Type": "text/html",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "default-src 'self'; object-src 'none'",
};

const publicStatus = {
  overall: "operational",
  services: ["registry", "deep-scan", "analysis", "notifications", "api"].map((id) => ({ id })),
  incidents: [],
};

const shellPaths = ["/", "/registry", "/compare", "/workspace", "/pricing", "/status", "/guides", "/guides/check-vscode-extension-safety", "/guides/scan-vsix-file", "/guides/vscode-extension-allowlist"];
const publicTools = ["check_extension_risk", "get_extension_release", "search_vscode_extensions", "get_guardrails_analysis_rules"].map((name) => ({ name, annotations: { readOnlyHint: true } }));

function verifyProductionDeployment({ fetchImpl, noticeOverride, ...options }) {
  return verifyProductionDeploymentImpl({ ...options, fetchImpl: async (url, init) => {
    if (url.pathname === "/api/public/inventory") return Response.json({ items: [{ extension_id: "Blackboxapp.blackbox", version: "2.8.53", assessment_current: true,
      scan_id: "review-scan", artifact_sha256: "a".repeat(64) }] });
    if (url.pathname === "/api/public/report-notices") return Response.json({ notice: noticeOverride ?? {
      scan_id: "02dbeb9d-d7a9-4dac-b9fa-52358078e54b", extension_id: "redhat.fabric8-analytics", version: "1.1.0",
      artifact_sha256: "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41", state: "corrected", public_note: "Withdrawn" } });
    return fetchImpl(url, init);
  } });
}

function releaseResponse(url) {
  const id = url.searchParams.get("extension");
  if (!id) return response(JSON.stringify({ error: "missing release" }), { status: 400 });
  const corrected = id === "redhat.fabric8-analytics";
  const extension_id = corrected ? id : "Blackboxapp.blackbox";
  const version = corrected ? "1.1.0" : "2.8.53";
  const scan_id = corrected ? "02dbeb9d-d7a9-4dac-b9fa-52358078e54b" : "review-scan";
  return Response.json({ verdict: "fail", decision: corrected ? "block" : "review", scan_id,
    checked: { extension_id, version, registry: "vs-marketplace", target_platform: "linux-x64", artifact_sha256: "a".repeat(64) },
    report: `/extensions/${extension_id}/versions/${version}/scans/${scan_id}` }, { status: 422 });
}

for (const [field, value] of [["registry", "openvsx"], ["target_platform", "win32-x64"],
  ["artifact_sha256", "c".repeat(64)], ["scan_id", "replacement"], ["extension_id", "blackboxapp.blackbox"]]) {
  test(`rejects mismatched gate ${field} despite identical verdicts`, async () => {
    await assert.rejects(verifyProductionDeployment({
      origin: "https://guardrails.example",
      fetchImpl: async url => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { headers: securityHeaders });
        if (url.pathname === "/api/status") return Response.json(publicStatus);
        if (url.pathname !== "/api/gate") return response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
        const gate = releaseResponse(url);
        if (url.searchParams.get("extension") !== "blackboxapp.blackbox") return gate;
        const body = await gate.json();
        if (field === "scan_id") body.scan_id = value;
        else body.checked[field] = value;
        body.report = `/extensions/${body.checked.extension_id}/versions/2.8.53/scans/${body.scan_id}`;
        return Response.json(body, { status: 422 });
      },
    }), /gate-casing/);
  });
}

for (const [id, failure] of [["blackboxapp.blackbox", "gate-casing"], ["redhat.fabric8-analytics", "gate-correction"]]) {
  test(`detects a missing or approved release in ${failure}`, async () => {
    await assert.rejects(verifyProductionDeployment({
      origin: "https://guardrails.example",
      ...(failure === "gate-correction" ? { noticeOverride: { state: "resolved" } } : {}),
      fetchImpl: async url => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { headers: securityHeaders });
        if (url.pathname === "/api/status") return Response.json(publicStatus);
        if (url.pathname === "/api/gate") {
          if (url.searchParams.get("extension") === id) return Response.json({ verdict: failure === "gate-casing" ? "unreviewed" : "pass" });
          return releaseResponse(url);
        }
        return response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      },
    }), new RegExp(failure));
  });
}

test("verifies homepage, gate request validation, and an anonymous MCP protocol", async () => {
  const calls = [];
  const checks = await verifyProductionDeployment({
    origin: "https://guardrails.example",
    fetchImpl: async (url, init) => {
      calls.push(url.pathname);
      if (shellPaths.includes(url.pathname)) return response("<title>GuardRails</title>", { status: 200, headers: securityHeaders });
      if (url.pathname === "/api/status") return response(JSON.stringify(publicStatus), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/gate") return releaseResponse(url);
      return response(JSON.stringify({ result: url.pathname === "/api/mcp" && init?.body?.includes("tools/list") ? { tools: publicTools } : { protocolVersion: "2025-06-18" } }), { status: 200 });
    },
  });
  assert.deepEqual(calls, [...shellPaths, "/api/status", ...Array(3).fill("/api/gate"), "/api/mcp", "/api/mcp"]);
  assert.equal(checks.every((check) => check.ok), true);
});

test("accepts an explicitly protected MCP endpoint while rejecting malformed gate behavior", async () => {
  await assert.rejects(
    verifyProductionDeployment({
      origin: "https://guardrails.example",
      fetchImpl: async (url) => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { status: 200, headers: securityHeaders });
        if (url.pathname === "/api/status") return response(JSON.stringify({ ...publicStatus, overall: "outage" }), { status: 503, headers: { "Content-Type": "application/json" } });
        if (url.pathname === "/api/gate") return response("not-json", { status: 200 });
        return response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer realm=guardrails-mcp" } });
      },
    }),
    /gate-validation/,
  );
});

test("rejects missing browser protections", async () => {
  await assert.rejects(
    verifyProductionDeployment({
      origin: "https://guardrails.example",
      fetchImpl: async (url) => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { status: 200, headers: { "Content-Type": "text/html" } });
        if (url.pathname === "/api/status") return response(JSON.stringify(publicStatus), { status: 200 });
        if (url.pathname === "/api/gate") return releaseResponse(url);
        return response(JSON.stringify({ result: { protocolVersion: "2025-06-18" } }), { status: 200 });
      },
    }),
    /security-headers/,
  );
});

test("rejects an incomplete public status payload", async () => {
  await assert.rejects(
    verifyProductionDeployment({
      origin: "https://guardrails.example",
      fetchImpl: async (url) => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { status: 200, headers: securityHeaders });
        if (url.pathname === "/api/status") return response(JSON.stringify({ overall: "operational", services: [], incidents: [] }), { status: 200 });
        if (url.pathname === "/api/gate") return releaseResponse(url);
        return response(JSON.stringify({ result: { protocolVersion: "2025-06-18" } }), { status: 200 });
      },
    }),
    /public-status-contract/,
  );
});

test("rejects an incomplete MCP public tool contract", async () => {
  await assert.rejects(
    verifyProductionDeployment({
      origin: "https://guardrails.example",
      fetchImpl: async (url, init) => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { status: 200, headers: securityHeaders });
        if (url.pathname === "/api/status") return response(JSON.stringify(publicStatus), { status: 200 });
        if (url.pathname === "/api/gate") return releaseResponse(url);
        return response(JSON.stringify({ result: init?.body?.includes("tools/list") ? { tools: publicTools.slice(0, 2) } : { protocolVersion: "2025-06-18" } }), { status: 200 });
      },
    }),
    /mcp-public-tool-contract/,
  );
});

test("rejects a supplied MCP token that fails authentication", async () => {
  await assert.rejects(
    verifyProductionDeployment({
      origin: "https://guardrails.example",
      mcpBearerToken: "test-token",
      fetchImpl: async (url, init) => {
        if (shellPaths.includes(url.pathname)) return response("GuardRails", { headers: securityHeaders });
        if (url.pathname === "/api/status") return response(JSON.stringify(publicStatus));
        if (url.pathname === "/api/gate") return releaseResponse(url);
        assert.equal(init.headers.Authorization, "Bearer test-token");
        assert.equal(init.redirect, "error");
        return response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer realm=guardrails-mcp" } });
      },
    }),
    /mcp-protocol-or-auth-boundary/,
  );
});
