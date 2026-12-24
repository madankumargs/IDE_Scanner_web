// Generate D1 statements for the website owner. Never read or print cookies or digests.
import { pathToFileURL } from "node:url";

export function statement([site, command, ...args]) {
  const origin = site === "pilot" ? "https://agent-pilot.abscissa.dev" :
    site === "production" ? "https://abscissa.dev" : null;
  if (!origin) throw Error("Choose pilot or production");
  const scope = "json_extract(tenant,'$[0]')='" + origin + "'";
  const active = scope + " AND expires>unixepoch('now')*1000";
  if (command === "status" && !args.length)
    return "SELECT (SELECT count(*) FROM agent_sessions WHERE " + active +
      ") AS sessions, (SELECT count(*) FROM agent_redirects WHERE " + active + ") AS pending;";
  if (command === "list" && !args.length)
    return "SELECT rowid AS ref, account, expires FROM agent_sessions WHERE " + active + " ORDER BY expires;";
  if (command === "end" && args.length === 3) {
    const [ref, account, expires] = args;
    if (/^[1-9][0-9]{0,18}$/.test(ref) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(account) &&
        /^[1-9][0-9]{12}$/.test(expires))
      return "DELETE FROM agent_sessions WHERE " + active + " AND rowid=" + ref +
        " AND account='" + account + "' AND expires=" + expires + " RETURNING rowid AS ended;";
  }
  throw Error("Expected status, list or end REF ACCOUNT EXPIRES");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(statement(process.argv.slice(2)));
