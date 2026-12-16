import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("next/cache", () => ({ unstable_cache: <T,>(fn: T) => fn }));

describe("public Marketplace search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reports a provider outage alongside the exact matches still available", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("open-vsx.org")) return new Response(null, { status: 503 });
      return Response.json({ results: [{ extensions: [{ extensionName: "tool", publisher: { publisherName: "Example" }, versions: [{ version: "1.0.0" }] }] }] });
    }));
    const response = await GET(new Request("https://guardrails.example/api/marketplace/search?q=example.tool"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      exact_matches: [{ extension_id: "Example.tool", registry: "vs-marketplace" }],
      unavailable_registries: ["openvsx"],
    });
  });

  it.each(["VyperGuard", "Vyper-Guard"])("keeps the exact display-name match for %s ahead of the result cap", async (query) => {
    vi.useFakeTimers();
    const exact = {
      extensionName: "vyper-analyzer",
      displayName: "Vyper Guard",
      publisher: { publisherName: "ExamplePublisher" },
      versions: [{ version: "1.0.0" }],
      statistics: [{ statisticName: "install", value: 6 }],
    };
    const popularNeighbors = Array.from({ length: 50 }, (_, index) => ({
      extensionName: `popular-guard-${index}`,
      displayName: `Popular Guard ${index}`,
      publisher: { publisherName: "VerifiedPublisher", isDomainVerified: true },
      versions: [{ version: "1.0.0" }],
      statistics: [{ statisticName: "install", value: 10_000 }],
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("open-vsx.org")) return Response.json({ extensions: [] });
      const term = JSON.parse(String(init?.body)).filters[0].criteria[0].value;
      return Response.json({ results: [{ extensions: term === "Vyper" ? [exact] : term === "Guard" ? popularNeighbors : [] }] });
    }));

    const response = await GET(new Request(`https://guardrails.example/api/marketplace/search?q=${encodeURIComponent(query)}`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.exact_match).toMatchObject({
      extension_id: "ExamplePublisher.vyper-analyzer",
      match_reason: "exact_name",
    });
    expect(body.results[0]).toMatchObject({ extension_id: "ExamplePublisher.vyper-analyzer" });
  });
});
