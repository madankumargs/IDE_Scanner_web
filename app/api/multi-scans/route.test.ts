import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  AuthenticationError: class extends Error {},
  session: vi.fn(), create: vi.fn(), retry: vi.fn(), history: vi.fn(), detail: vi.fn(), usage: vi.fn(),
  createLimit: vi.fn(), retryLimit: vi.fn(),
  BatchError: class extends Error { constructor(public status: number, message: string) { super(message); } },
  SelectionError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env: deps.env }) }));
vi.mock("@/lib/auth", () => ({ authenticated: deps.session, AuthenticationError: deps.AuthenticationError }));
vi.mock("@/lib/multiScan/repository", () => ({
  createBatch: deps.create, listBatches: deps.history, getUsage: deps.usage,
  getBatch: deps.detail, retryItem: deps.retry, BatchError: deps.BatchError,
}));
vi.mock("@/lib/multiScan/validation", () => ({ SelectionError: deps.SelectionError }));

import { GET as history, POST as create } from "./route";
import { GET as detail } from "./[id]/route";
import { GET as usage } from "./usage/route";
import { POST as retry } from "./[id]/items/[itemId]/retry/route";

const origin = "https://abscissa.dev";
const url = origin + "/api/multi-scans";
const items = [{ extension_id: "publisher.name", version: "1.2.3" }];
const params = Promise.resolve({ id: "batch", itemId: "item" });
function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST", headers: { origin, "Content-Type": "application/json", "Idempotency-Key": "opaque-key", "X-Expected-User": "account", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  deps.session.mockResolvedValue({ user: { id: "account" }, provider: "cloudflare" });
  deps.env = {
    MULTI_SCAN_ENABLED: "true",
    MULTI_SCAN_CREATE_LIMIT: { limit: deps.createLimit.mockResolvedValue({ success: true }) },
    MULTI_SCAN_RETRY_LIMIT: { limit: deps.retryLimit.mockResolvedValue({ success: true }) },
  };
});

describe("account-scoped multi-scanning API", () => {
  const routes = [
    ["history", () => history(new Request(url))],
    ["usage", () => usage(new Request(url + "/usage"))],
    ["detail", () => detail(new Request(url + "/batch"), { params })],
    ["creation", () => create(post({ items }))],
    ["retry", () => retry(post({ attempt_number: 1 }), { params })],
  ] as const;

  it.each(routes)("hides %s while disabled and rejects unauthenticated access", async (_, call) => {
    deps.env.MULTI_SCAN_ENABLED = "false";
    expect((await call()).status).toBe(404);
    expect(deps.session).not.toHaveBeenCalled();
    deps.env.MULTI_SCAN_ENABLED = "true";
    deps.session.mockRejectedValue(new deps.AuthenticationError());
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(deps.createLimit).not.toHaveBeenCalled();
    expect(deps.retryLimit).not.toHaveBeenCalled();
  });

  it("requires a Cloudflare account for private batch storage", async () => {
    deps.session.mockResolvedValue({ user: { id: "legacy" }, provider: "supabase" });
    expect((await create(post({ items }))).status).toBe(401);
    expect(deps.create).not.toHaveBeenCalled();
  });

  it("returns 200 for an idempotent replay", async () => {
    deps.create.mockResolvedValue({ id: "existing", replayed: true });
    const replay = await create(post({ items }));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ id: "existing" });
  });

  it("reads only the session account's history, usage and exact batch", async () => {
    deps.history.mockResolvedValue({ batches: [{ id: "batch" }] });
    deps.usage.mockResolvedValue({ batches_used: 2 });
    deps.detail.mockResolvedValue({ id: "batch" });
    const list = await history(new Request(url + "?cursor=after&user_id=outsider"));
    expect(list.headers.get("cache-control")).toContain("no-store");
    expect(await list.json()).toEqual({ batches: [{ id: "batch" }] });
    expect(await (await usage(new Request(url + "/usage"))).json()).toEqual({ batches_used: 2, user_id: "account" });
    expect(await (await detail(new Request(url + "/batch"), { params })).json()).toEqual({ id: "batch" });
    expect(deps.history).toHaveBeenCalledWith("account", "after");
    expect(deps.usage).toHaveBeenCalledWith("account");
    expect(deps.detail).toHaveBeenCalledWith("account", "batch");
  });

  it("binds creation and private reads to the authenticated principal before rate limiting", async () => {
    const missing = post({ items });
    missing.headers.delete("X-Expected-User");
    expect((await create(missing)).status).toBe(409);
    deps.session.mockResolvedValue({ user: { id: "account-b" }, provider: "cloudflare" });
    const switched = await create(post({ items }));
    expect(switched.status).toBe(409);
    expect(await switched.json()).toMatchObject({ code: "principal_changed" });
    expect((await history(new Request(url, { headers: { "X-Expected-User": "account" } }))).status).toBe(409);
    expect(deps.createLimit).not.toHaveBeenCalled();
    expect(deps.create).not.toHaveBeenCalled();
    expect(deps.history).not.toHaveBeenCalled();
  });

  it("rejects a stale tab after logout without creating a batch", async () => {
    deps.session.mockRejectedValue(new deps.AuthenticationError());
    expect((await create(post({ items }))).status).toBe(401);
    expect(deps.create).not.toHaveBeenCalled();
    expect(deps.createLimit).not.toHaveBeenCalled();
  });

  it("rejects stale or missing retry principals before debiting any limiter", async () => {
    const missing = post({ attempt_number: 1 });
    missing.headers.delete("X-Expected-User");
    expect((await retry(missing, { params })).status).toBe(409);
    deps.session.mockResolvedValue({ user: { id: "account-b" }, provider: "cloudflare" });
    const response = await retry(post({ attempt_number: 1 }), { params });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "principal_changed" });
    expect(deps.retryLimit).not.toHaveBeenCalled();
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it("submits only the selection and request key, ignoring client-supplied ownership and usage", async () => {
    deps.create.mockResolvedValue({ id: "new" });
    const response = await create(post({ items, user_id: "outsider", batches_used: 0 }));
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ id: "new" });
    expect(deps.create).toHaveBeenCalledWith("account", "opaque-key", items);
    expect(deps.createLimit).toHaveBeenCalledWith({ key: "account" });
    expect(deps.retryLimit).not.toHaveBeenCalled();
  });

  it("passes the exact failed attempt to retry under a separate account limit", async () => {
    deps.retry.mockResolvedValue({ status: "queued" });
    const response = await retry(post({ attempt_number: 2, user_id: "outsider" }), { params });
    expect(response.status).toBe(202);
    expect(deps.retry).toHaveBeenCalledWith("account", "batch", "item", 2);
    expect(deps.retryLimit).toHaveBeenCalledWith({ key: "account" });
    expect(deps.createLimit).not.toHaveBeenCalled();
  });

  it("rejects missing or untrusted origins before using the rate limit", async () => {
    const request = post({ items });
    request.headers.delete("origin");
    expect((await create(request)).status).toBe(403);
    expect((await retry(post({ attempt_number: 1 }, { origin: "https://elsewhere.test" }), { params })).status).toBe(403);
    expect(deps.createLimit).not.toHaveBeenCalled();
    expect(deps.retryLimit).not.toHaveBeenCalled();
  });

  it("enforces the body limit on the declared and the actual byte count", async () => {
    expect((await create(post({ items }, { "Content-Length": "999999" }))).status).toBe(413);
    expect((await create(post({ items, large: "x".repeat(65536) }))).status).toBe(413);
    expect(deps.create).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON, non-objects, wrong media types and missing request keys", async () => {
    expect((await create(post("{bad"))).status).toBe(400);
    expect((await create(post([]))).status).toBe(400);
    expect((await create(post({ items }, { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await create(post({ items }, { "Idempotency-Key": "" }))).status).toBe(400);
    expect((await create(post({ items }, { "Idempotency-Key": "x".repeat(129) }))).status).toBe(400);
    expect(deps.create).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, "1", null, 4])("rejects invalid attempt %s before retry", async attempt_number => {
    expect((await retry(post({ attempt_number }), { params })).status).toBe(400);
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it("distinguishes a short throttle from exhausted daily usage", async () => {
    deps.createLimit.mockResolvedValueOnce({ success: false });
    const response = await create(post({ items }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(deps.create).not.toHaveBeenCalled();
    deps.create.mockRejectedValue(new deps.BatchError(429, "Daily allowance exhausted."));
    const quota = await create(post({ items }));
    expect(quota.status).toBe(429);
    expect(quota.headers.has("retry-after")).toBe(false);
    expect(await quota.json()).toMatchObject({ error: "Daily allowance exhausted." });
  });

  it("fails closed on missing or failing rate limiters", async () => {
    delete deps.env.MULTI_SCAN_RETRY_LIMIT;
    expect((await retry(post({ attempt_number: 1 }), { params })).status).toBe(503);
    deps.createLimit.mockRejectedValue(new Error("internal credentials"));
    const response = await create(post({ items }));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("credentials");
    expect(deps.create).not.toHaveBeenCalled();
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it("returns controlled selection and ownership errors, masking unexpected failures", async () => {
    deps.create.mockRejectedValue(new deps.SelectionError(422, "Unsupported selection."));
    const selection = await create(post({ items }));
    expect(selection.status).toBe(422);
    expect(await selection.json()).toMatchObject({ error: "Unsupported selection." });
    deps.detail.mockRejectedValue(new deps.BatchError(404, "Not found."));
    expect((await detail(new Request(url), { params })).status).toBe(404);
    deps.session.mockRejectedValue(new Error("private data"));
    const response = await history(new Request(url));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private data");
  });
});
