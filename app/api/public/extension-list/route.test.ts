import { describe, expect, it } from "vitest";
import { POST } from "./route";

describe("disabled public extension list", () => {
  it("rejects all requests without exposing lookup or quota behavior", async () => {
    const response = await POST();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
