import "server-only";
import type { PrivateDatabase } from "../cloudflarePrivate";
import { runtimeEnv } from "../runtimeEnv";
import { startBatchAdmission as admit } from "./coordinator";

// Only Next requests resolve OpenNext's context. Cron supplies its own bindings.
export function startBatchAdmission(db: PrivateDatabase, now = new Date()) {
  return admit(db, {
    GITHUB_ACTIONS_TOKEN: runtimeEnv("GITHUB_ACTIONS_TOKEN"),
    GITHUB_REPO_OWNER: runtimeEnv("GITHUB_REPO_OWNER"),
    GITHUB_SCANNER_REPO: runtimeEnv("GITHUB_SCANNER_REPO"),
  }, now);
}
