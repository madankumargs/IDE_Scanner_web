import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { publicationFreshSince } from "./publication-freshness.mjs";
import { defaultMarketplacePageCount } from "./marketplace-pagination.mjs";
import { fetchMarketplacePages, mergeRankedCandidates, selectCandidateWindow } from "./candidate-discovery.mjs";

const scannerBuild = String(process.env.SCANNER_BUILD || "")
  .trim()
  .toLowerCase();
const scanDatabase =
  process.env.CLOUDFLARE_SCAN_DATABASE || "abscissa-scan-data";
const batchLimit = boundedInteger("SCAN_BATCH_LIMIT", 100, 1, 10_000);
const cohortLimit = boundedInteger("COHORT_LIMIT", 250, 1, 10_000);
const freshSince = publicationFreshSince(process.env.PUBLICATION_FRESH_SINCE);
const candidateOffset = boundedInteger("COHORT_OFFSET", 0, 0, 10_000);
const requestedCandidateCount = Math.min(batchLimit, cohortLimit);
const marketplacePageCount = boundedInteger(
  "MARKETPLACE_PAGE_COUNT",
  defaultMarketplacePageCount(candidateOffset + requestedCandidateCount),
  1,
  100,
);
const requireActiveRelease =
  String(process.env.REQUIRE_ACTIVE_RELEASE || "")
    .trim()
    .toLowerCase() === "true";
if (!/^[0-9a-f]{40}$/.test(scannerBuild)) {
  throw new Error(
    "SCANNER_BUILD must be a full 40-character scanner commit SHA.",
  );
}

if (requireActiveRelease) {
  const active = queryD1(`
    SELECT r.id,r.scanner_build,r.expected_reports,r.report_count_at_activation,
           r.accuracy_gate_corpus_id,r.accuracy_gate_corpus_version,r.accuracy_gate_sha256,
           (SELECT COUNT(DISTINCT rr.scan_id)
            FROM app_scan_publication_release_reports rr
            WHERE rr.release_id=r.id) AS release_report_count
    FROM app_scan_publication_releases r
    WHERE r.active=1
    LIMIT 1
  `)[0];
  if (
    !active ||
    String(active.scanner_build || "").toLowerCase() !== scannerBuild ||
    Number(active.expected_reports) < 1 ||
    Number(active.report_count_at_activation) !==
      Number(active.expected_reports) ||
    Number(active.release_report_count) !== Number(active.expected_reports) ||
    !String(active.accuracy_gate_corpus_id || "").trim() ||
    !String(active.accuracy_gate_corpus_version || "").trim() ||
    !/^[0-9a-f]{64}$/i.test(String(active.accuracy_gate_sha256 || ""))
  ) {
    throw new Error(
      "Bulk scans require an active accuracy-attested Cloudflare release for the requested scanner build.",
    );
  }
}

const rows = freshSince ? [] : queryD1(`
  SELECT extension_id,chunk_index,payload
  FROM registry_product_chunks
  ORDER BY extension_id,chunk_index
`);
const products = new Map();
for (const row of rows) {
  const extensionId = String(row.extension_id || "").trim();
  if (!extensionId) continue;
  const chunks = products.get(extensionId) || [];
  chunks.push(String(row.payload || ""));
  products.set(extensionId, chunks);
}

let candidates = [];
const candidateByKey = new Map();
if (freshSince) {
  if (candidateOffset !== 0 || batchLimit !== cohortLimit) {
    throw new Error("A public freshness refresh requires one complete cohort with no offset.");
  }
  const active = queryD1(`
    SELECT m.extension_id,m.version
    FROM app_scan_publication_releases a
    JOIN app_scan_publication_release_reports m ON m.release_id=a.id
    WHERE a.active=1
    ORDER BY m.extension_id,m.version
  `);
  for (const row of active) {
    const extensionId = String(row.extension_id || "").trim();
    const version = String(row.version || "").trim();
    if (extensionId && version) candidateByKey.set(`${extensionId.toLowerCase()}@${version}`, { extensionId, version, rank: 0, source: "active-publication" });
  }
  if (candidateByKey.size !== requestedCandidateCount) {
    throw new Error(`Expected ${requestedCandidateCount} distinct active release members, found ${candidateByKey.size}.`);
  }
}
const extensionMatch = (id) => freshSince ? `extension_id=${sql(id)}` : `lower(extension_id)=lower(${sql(id)})`;
const reusableStatus = freshSince
  ? `(status IN ('queued','running') OR (status='complete' AND completed_at>=${sql(freshSince)}))`
  : "status IN ('queued','running','complete')";
for (const chunks of products.values()) {
  let product;
  try {
    product = JSON.parse(chunks.join(""));
  } catch {
    continue;
  }
  const extension =
    product?.extension && typeof product.extension === "object"
      ? product.extension
      : {};
  const versions = Array.isArray(product?.versions) ? product.versions : [];
  const latest =
    versions.find((item) => item?.is_latest === true) || versions[0];
  const extensionId = String(extension.id || latest?.extension_id || "").trim();
  const version = String(latest?.version || "").trim();
  if (!extensionId || !version) continue;
  const candidate = {
    extensionId,
    version,
    rank: extension.catalog_rank != null && Number.isFinite(Number(extension.catalog_rank))
      ? Number(extension.catalog_rank)
      : Number.MAX_SAFE_INTEGER,
    source: "d1-catalog",
    registry: extension.registry,
  };
  candidateByKey.set(`${extensionId.toLowerCase()}@${version}`, candidate);
}

// The D1 mirror can contain only the last published products. Offset windows
// require discovery through the *end* of the window, not just the batch size.
// Refresh-exact mode must never introduce other releases or change membership.
if (freshSince) {
  candidates = [...candidateByKey.values()].sort((left, right) =>
    `${left.extensionId}@${left.version}`.localeCompare(`${right.extensionId}@${right.version}`),
  );
} else {
  const catalog = [...candidateByKey.values()];
  candidates = mergeRankedCandidates(catalog);
  if (candidates.length < candidateOffset + requestedCandidateCount) {
    const marketplace = await fetchMarketplacePages(marketplacePageCount, marketplacePage);
    candidates = mergeRankedCandidates(catalog, marketplace);
  }
}
const selected = selectCandidateWindow(candidates, candidateOffset, requestedCandidateCount);

const now = new Date().toISOString();
const statements = selected.map((item) => {
  const id = `candidate-${randomUUID()}`;
  const values = [
    id,
    item.extensionId,
    item.version,
    "deep",
    "queued",
    "queued",
    "candidate-publication",
    "public_intelligence",
    scannerBuild,
    now,
    now,
    now,
  ].map(sql);
  return `INSERT INTO app_scan_jobs(id,extension_id,version,profile,status,lifecycle_stage,requester_hash,scan_purpose,expected_scanner_build,created_at,updated_at,last_event_at) SELECT ${values.join(",")} WHERE NOT EXISTS (SELECT 1 FROM app_scan_jobs WHERE ${extensionMatch(item.extensionId)} AND version=${sql(item.version)} AND scan_purpose='public_intelligence' AND expected_scanner_build=${sql(scannerBuild)} AND ${reusableStatus});`;
});

const temp = await mkdtemp(join("/tmp", "guardrails-candidate-d1-"));
const sqlPath = join(temp, "queue.sql");
try {
  await writeFile(sqlPath, `${statements.join("\n")}\n`, "utf8");
  execFileSync(
    "npx",
    ["wrangler", "d1", "execute", scanDatabase, "--remote", "--file", sqlPath],
    { stdio: "inherit" },
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
let verification = "passed";
try {
  const missing = verifySelectedJobs(selected, scannerBuild);
  if (missing.length) {
    const sample = missing
      .slice(0, 10)
      .map((item) => `${item.extensionId}@${item.version}`)
      .join(", ");
    throw new Error(
      `D1 candidate queue verification failed for ${missing.length} selected artifacts; sample: ${sample}`,
    );
  }
} catch (error) {
  // The INSERT statements above are idempotent and already completed as one
  // D1 import. Cloudflare's free tier can reject only the read-back query
  // after a successful write; let workers drain the staged cohort and leave
  // exact completeness to the publication validator.
  if (!isDailyRowReadLimitError(error)) throw error;
  verification = "skipped-d1-daily-row-read-limit";
  console.warn(
    "Candidate queue write succeeded; D1 read-back verification was skipped because the daily row-read limit is exhausted.",
  );
}
console.log(
  JSON.stringify(
    {
      scanner_build: scannerBuild,
      require_active_release: requireActiveRelease,
      marketplace_page_count: marketplacePageCount,
      candidate_offset: candidateOffset,
      available: candidates.length,
      selected: selected.length,
      verification,
      candidates: selected,
    },
    null,
    2,
  ),
);

function verifySelectedJobs(items, build) {
  const present = new Set();
  // Keep the verification predicate below under Cloudflare D1's SQLite
  // expression-depth limit. A 100-item cohort becomes one OR branch per
  // extension/version pair, so verify in small bounded batches.
  for (const batch of chunks(items, 25)) {
    const identityFilter = batch
      .map(
        (item) =>
          `(${extensionMatch(item.extensionId)} AND version=${sql(item.version)})`,
      )
      .join(" OR ");
    const rows = queryD1(`
      SELECT extension_id,version
      FROM app_scan_jobs
      WHERE scan_purpose='public_intelligence'
        AND expected_scanner_build=${sql(build)}
        AND ${reusableStatus}
        AND (${identityFilter})
    `);
    for (const row of rows)
      present.add(
        `${String(row.extension_id || "").toLowerCase()}@${String(row.version || "")}`,
      );
  }
  return items.filter(
    (item) => !present.has(`${item.extensionId.toLowerCase()}@${item.version}`),
  );
}

function chunks(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size)
    result.push(items.slice(index, index + size));
  return result;
}

function queryD1(command) {
  const raw = execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      scanDatabase,
      "--remote",
      "--command",
      command,
      "--json",
    ],
    {
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  const payload = JSON.parse(raw);
  return Array.isArray(payload?.[0]?.results) ? payload[0].results : [];
}

function isDailyRowReadLimitError(error) {
  const message =
    error instanceof Error
      ? [
          error.message,
          error.stack,
          error.stdout,
          error.stderr,
          ...(Array.isArray(error.output) ? error.output : []),
        ]
          .filter(Boolean)
          .join("\n")
      : String(error);
  return (
    message.includes("code: 7500") || message.includes("daily row read limit")
  );
}

function boundedInteger(name, fallback, minimum, maximum) {
  const raw = String(process.env[name] || "").trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return value;
}

function sql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function marketplacePage(page) {
  const response = await fetch(
    "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1",
    {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json;api-version=7.2-preview.1",
        "User-Agent": "guardrails-public-publication-queue",
      },
      body: JSON.stringify({
        filters: [
          {
            criteria: [{ filterType: 8, value: "Microsoft.VisualStudio.Code" }],
            pageNumber: page,
            pageSize: 100,
            sortBy: 4,
          },
        ],
        flags: 914,
      }),
    },
  );
  if (!response.ok) {
    const error = new Error(
      `Marketplace catalog request failed with HTTP ${response.status} on page ${page}.`,
    );
    error.status = response.status;
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
      error.retryAfterMs = Number(retryAfter) * 1000;
    }
    throw error;
  }
  const payload = await response.json();
  return (payload?.results?.[0]?.extensions || []).flatMap(
    (extension, index) => {
      const publisher = String(
        extension?.publisher?.publisherName || "",
      ).trim();
      const name = String(extension?.extensionName || "").trim();
      const version = String(extension?.versions?.[0]?.version || "").trim();
      if (!publisher || !name || !version) return [];
      return [
        {
          extensionId: `${publisher}.${name}`,
          version,
          rank: (page - 1) * 100 + index + 1,
          source: "marketplace",
        },
      ];
    },
  );
}
