import { readFile, stat, writeFile } from "node:fs/promises";
import {
  DISCOVERY_PAGE_SIZE,
  buildDualRegistryManifest,
  discoverDualRegistryMetadata,
  encodeDualRegistryManifest,
} from "./dual-registry-discovery.mjs";

const args = process.argv.slice(2);
const valued = new Set(["--fixture", "--out", "--marketplace-pages", "--openvsx-pages", "--target-distinct", "--min-marketplace", "--min-openvsx"]);
const options = new Map();
for (let index = 0; index < args.length; index++) {
  const argument = args[index];
  if (options.has(argument)) throw new Error(`Duplicate option ${argument}.`);
  if (argument === "--live-metadata") options.set(argument, true);
  else if (valued.has(argument) && args[index + 1] && !args[index + 1].startsWith("--")) {
    options.set(argument, args[++index]);
  } else {
    throw new Error(`Unexpected or incomplete option ${argument}.`);
  }
}
if (options.has("--fixture") === options.has("--live-metadata") || !options.has("--out")) {
  throw new Error("Choose exactly one of --fixture FILE or --live-metadata and provide --out FILE. No queue or scan action is supported.");
}
const integer = (name, fallback, maximum) => {
  const raw = options.get(name);
  if (raw != null && !/^\d+$/.test(String(raw))) throw new Error(`Invalid integer option ${name}.`);
  const value = raw == null ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid bounds for ${name}.`);
  return value;
};
const targetDistinct = integer("--target-distinct", 10_000, 10_000);
if (targetDistinct < 2) throw new Error("Dual-provider target must contain at least two distinct IDs.");
const minMarketplace = integer("--min-marketplace", Math.max(1, Math.floor(targetDistinct * 0.8)), targetDistinct - 1);
const minOpenVsx = integer("--min-openvsx", Math.max(1, Math.floor(targetDistinct * 0.1)), targetDistinct - 1);
if (minMarketplace + minOpenVsx > targetDistinct) throw new Error("Provider minimums exceed target.");

let fetcher = fetch;
let sleep;
let fixture = null;
if (options.has("--fixture")) {
  const file = options.get("--fixture");
  if ((await stat(file)).size > 32 * 1024 * 1024) throw new Error("Fixture exceeds its 32 MB input limit.");
  fixture = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(fixture?.marketplace) || !Array.isArray(fixture?.openvsx)
    || fixture.marketplace.length < 1 || fixture.openvsx.length < 1) {
    throw new Error("Fixture requires nonempty marketplace and openvsx arrays of raw response pages.");
  }
  // Mock transports exercise exactly the same parsers as live metadata.
  // Fixture mode cannot perform a network request.
  fetcher = async (input, init) => {
    const url = new URL(input);
    const marketplace = url.hostname === "marketplace.visualstudio.com";
    if (!marketplace && url.hostname !== "open-vsx.org") throw new Error("Unexpected fixture transport provider.");
    const page = marketplace
      ? JSON.parse(init.body).filters[0].pageNumber
      : Number(url.searchParams.get("offset")) / DISCOVERY_PAGE_SIZE + 1;
    const response = (marketplace ? fixture.marketplace : fixture.openvsx)[page - 1];
    if (response === undefined) return { ok: false, status: 400 };
    return { ok: true, json: async () => response };
  };
  sleep = async () => {};
}
const marketplacePages = integer("--marketplace-pages", fixture ? Math.min(100, fixture.marketplace.length) : 3, 100);
const openVsxPages = integer("--openvsx-pages", fixture ? Math.min(100, fixture.openvsx.length) : 3, 100);
const sources = await discoverDualRegistryMetadata({ marketplacePages, openVsxPages, fetcher, sleep });
const manifest = buildDualRegistryManifest({ sources, targetDistinct, minMarketplace, minOpenVsx });
const { content, sha256 } = encodeDualRegistryManifest(manifest);
await writeFile(options.get("--out"), content, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({
  output: options.get("--out"),
  schema_version: manifest.schema_version,
  fixture_mode: Boolean(fixture),
  manifest_sha256: sha256,
  queue_compatible: false,
  target_distinct_extension_ids: targetDistinct,
  ...manifest.summary,
}, null, 2));
// The artifact remains useful for diagnosing shortages, but a caller must
// not confuse an incomplete rehearsal with meeting the target.
if (!manifest.summary.planning_target_met) process.exitCode = 2;
