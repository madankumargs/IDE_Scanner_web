// Refresh explicitly: node scripts/refresh-marketplace-removals.mjs
// The application serves a reviewed snapshot and never fetches the feed on search.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function parseMarketplaceRemovals(markdown) {
  const rows = new Map();
  const entries = /^\s*\|\s*([\w-]{1,128}\.[\w.-]{1,128})\s*\|\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*\|\s*([A-Za-z][A-Za-z ,/-]{0,48}?)\s*(?:\||$)/gm;
  for (const [, id, month, day, year, reason] of markdown.matchAll(entries)) {
    const date = year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0");
    const parsed = new Date(date);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) continue;
    const normalizedId = id.toLowerCase();
    const key = JSON.stringify([normalizedId, date, reason.toLowerCase()]);
    if (!rows.has(key)) rows.set(key, [normalizedId, date, reason]);
  }
  return [...rows.values()].sort(([aId, aDate, aReason], [bId, bDate, bReason]) =>
    aId.localeCompare(bId) || bDate.localeCompare(aDate) || aReason.localeCompare(bReason));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = "https://raw.githubusercontent.com/microsoft/vsmarketplace/main/RemovedPackages.md";
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  if (!res.ok) throw new Error("Marketplace history unavailable: " + res.status);
  const bytes = Buffer.from(await res.arrayBuffer());
  const markdown = bytes.toString("utf8");
  const entries = parseMarketplaceRemovals(markdown);
  if (!markdown.startsWith("# History of Extensions Removed from VS Marketplace") || entries.length < 2000) {
    throw new Error("Unexpected Marketplace history; snapshot unchanged.");
  }
  const sourceBlob = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  const json = '{\n  "sourceBlob": "' + sourceBlob + '",\n  "entries": [\n' +
    entries.map((entry) => "    " + JSON.stringify(entry)).join(",\n") + '\n  ]\n}\n';
  await writeFile(new URL("../lib/marketplaceRemovals.snapshot.json", import.meta.url), json);
  console.log("Saved " + entries.length + " Marketplace removal notices.");
}
