import { it } from "vitest";

// Executes the full deterministic Node SQLite fixture, not Workerd/Cloudflare,
// auth, Wrangler or deployment. Kept separate from the operator-only commands.
it("runs the private pilot two-phase local storage and transport proof", async () => {
  await import("./pilot-test.mjs");
}, 120_000);
