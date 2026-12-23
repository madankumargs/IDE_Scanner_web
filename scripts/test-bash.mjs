import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Git for Windows exposes git.exe on PATH but usually leaves Bash in Git/bin.
const windows = process.platform === "win32";
const gitBash = windows && join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe");

export function runBash(args, options) {
  const bash = gitBash && existsSync(gitBash) ? gitBash : "bash";
  // Sourced scripts can have CRLF endings in Windows checkouts.
  const result = spawnSync(bash, windows ? ["-o", "igncr", ...args] : args, options);
  if (result.error) throw result.error;
  return result;
}
