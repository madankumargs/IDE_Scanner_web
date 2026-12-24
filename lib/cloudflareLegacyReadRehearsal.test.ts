import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const binding = vi.hoisted(() => ({ privateDb: vi.fn(), legacyScanDb: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflarePrivate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloudflarePrivate")>()),
  privateDb: binding.privateDb,
  legacyScanDb: binding.legacyScanDb,
}));

import { getCloudflareAuthorizedScanProduct, getCloudflarePublishedScanProduct, getCloudflareScanProduct, getCloudflareSourcePreview } from "@/lib/cloudflareDeepScan";
import { sessionHash } from "@/lib/cloudflarePrivate";
import { isPublicRoutePath } from "@/lib/publicRequestPolicy";

// Offline only. These stores and identities never point at a Worker, Cloudflare,
// a real user or a real credential. The checker is intentionally not exported.
const extensionId = "fixture.example";
const version = "1.0.0";
const newer = "2.0.0";
const digest = "a".repeat(64);
const wrongDigest = "b".repeat(64);
const ts = "2026-11-01T00:00:00.000Z";
const migrations = [
  "0003_private_guardrails.sql",
  "0005_guest_deep_scan_trials.sql",
  "0012_scan_publication_releases.sql",
  "0013_publication_accuracy_gate.sql",
  "0014_scan_report_previews.sql",
  "0015_scan_report_chunks.sql",
];
// The app's pinned Node declarations predate the SQLite module that ships
// with the project's Node 22 runtime. Only bind the fixture methods used here.
type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
type FixtureDatabase = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): {
    get(...values: SqlValue[]): SqlRow | undefined;
    all(...values: SqlValue[]): SqlRow[];
    run(...values: SqlValue[]): unknown;
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (file: string) => FixtureDatabase;
};
const opens = new Set<FixtureDatabase>();
const fixtureGuest = "fixture-only-guest-not-a-credential";

function sqlite() {
  const db = new DatabaseSync(":memory:");
  opens.add(db);
  for (const name of migrations) db.exec(readFileSync(new URL(`../d1/migrations/${name}`, import.meta.url), "utf8"));
  return db;
}

const queryLog: { db: FixtureDatabase; sql: string; values: string[] }[] = [];
function readOnlyD1(db: FixtureDatabase) {
  return { prepare: (sql: string) => ({
    bind: (...values: string[]) => ({
      first: async () => { queryLog.push({ db, sql, values }); return db.prepare(sql).get(...values) ?? null; },
      all: async () => ({ results: db.prepare(sql).all(...values) }),
    }),
  }) };
}

function user(db: FixtureDatabase, id: string, subject: string, email: string) {
  db.prepare("INSERT INTO app_users(id,email,provider,provider_subject,created_at,updated_at) VALUES(?,?,'github',?,?,?)").run(id, email, subject, ts, ts);
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

function add(db: FixtureDatabase, scanId: string, purpose: string, releaseVersion = version, corruptDigest = false) {
  const job = `job-${scanId}`;
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,created_at,updated_at) VALUES(?,?,?,?,'complete',?,?)").run(job, extensionId, releaseVersion, purpose, ts, ts);
  const payload = JSON.stringify({
    metadata: { profile: "deep", created_at: ts },
    extensions: [{
      extension_id: extensionId, version: releaseVersion, analysis_status: "complete",
      decision: "allow", artifact_identity: { extension_id: extensionId, version: releaseVersion, sha256: digest },
      artifact_inventory: { source_previews: [{ path: "fixture.txt", content: "omitted by the report reader" }] },
    }],
  });
  db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)")
    .run(scanId, job, extensionId, releaseVersion, digest, JSON.stringify({ chunked: true, chunk_count: 2, sha256: corruptDigest ? wrongDigest : sha(payload) }), ts);
  const midpoint = Math.floor(payload.length / 2);
  const chunk = db.prepare("INSERT INTO app_scan_report_chunks(scan_id,chunk_index,content) VALUES(?,?,?)");
  chunk.run(scanId, 0, payload.slice(0, midpoint));
  chunk.run(scanId, 1, payload.slice(midpoint));
  return job;
}

type Selection = { id: string; version: string; scanId: string; packageDigest: string };
type Principal = { userId?: string; guestToken?: string };
type Subject = { provider?: string; provider_subject?: string };

const select = (scanId: string, releaseVersion = version): Selection =>
  ({ id: extensionId, version: releaseVersion, scanId, packageDigest: digest });

let active: FixtureDatabase;
let archive: FixtureDatabase;
const accessArchive = vi.fn<() => ReturnType<typeof readOnlyD1>>();

beforeEach(() => {
  queryLog.length = 0;
  active = sqlite();
  archive = sqlite();
  user(active, "current-member", "member-subject", "new-address@fixture.invalid");
  user(active, "current-other", "other-subject", "old-address@fixture.invalid");
  user(archive, "legacy-member", "member-subject", "old-address@fixture.invalid");
  const publicJob = add(archive, "public", "public_intelligence");
  const privateJob = add(archive, "private", "user_request");
  const guestJob = add(archive, "guest", "guest_trial");
  const corruptJob = add(archive, "corrupt", "user_request", version, true);
  add(active, "newer", "public_intelligence", newer);
  add(active, "collision", "public_intelligence", newer);
  add(archive, "collision", "guest_trial");
  add(archive, "unattested", "public_intelligence", newer);
  add(archive, "past-public", "public_intelligence");
  add(archive, "never-published", "public_intelligence");
  add(archive, "wrong-member-hash", "public_intelligence");
  const subscriber = archive.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES(?,'legacy-member',?)");
  for (const job of [publicJob, privateJob, corruptJob]) subscriber.run(job, ts);
  const access = archive.prepare("INSERT INTO app_guest_scan_access(job_id,token_hash,trial_key,created_at) VALUES(?,?,'fixture-key',?)");
  access.run(guestJob, sessionHash(fixtureGuest), ts);
  access.run("job-collision", sessionHash(fixtureGuest), ts);
  archive.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES('attested','fixture','fixture','fixture','fixture',1,1,1,?,'fixture','1',?)").run(ts, digest);
  archive.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES('attested','public',?,?,?)").run(extensionId, version, digest);
  const historical = archive.prepare("INSERT INTO app_scan_publication_releases(id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,activated_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES(?,'fixture','fixture','fixture','fixture',1,1,0,?,?,'fixture','1',?)");
  historical.run("past-release", ts, ts, digest);
  historical.run("never-active", ts, null, digest);
  historical.run("wrong-hash-release", ts, ts, digest);
  const addMembership = archive.prepare("INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256) VALUES(?,?,?,?,?)");
  addMembership.run("past-release", "past-public", extensionId, version, digest);
  addMembership.run("never-active", "never-published", extensionId, version, digest);
  addMembership.run("wrong-hash-release", "wrong-member-hash", extensionId, version, wrongDigest);
  archive.exec("PRAGMA query_only=ON");
  active.exec("PRAGMA query_only=ON");
  binding.privateDb.mockReset().mockImplementation(() => readOnlyD1(active));
  binding.legacyScanDb.mockReset().mockReturnValue(null);
  accessArchive.mockReset().mockImplementation(() => readOnlyD1(archive));
});

// Prove only explicit, read-only staging routing. An active lookup error or
// existing scan ID is not a miss, and an active/legacy account match must
// use a provider/subject pair. Public candidates come from an explicit,
// independently matched fixture identity, not the archive alone.
async function readArchived(selection: Selection, principal: Principal = {}, enabled = false) {
  if (!enabled || !/^[a-f0-9]{64}$/.test(selection.packageDigest)) return null;
  const { id, version: selectedVersion, scanId, packageDigest } = selection;
  try {
    if (active.prepare("SELECT 1 FROM app_scan_reports WHERE scan_id=?").get(scanId)) return null;
    let legacyUserId: string | undefined;
    if (principal.userId) {
      const identity = active.prepare("SELECT provider,provider_subject FROM app_users WHERE id=?").get(principal.userId) as Subject | undefined;
      if (identity?.provider && identity.provider_subject) {
        legacyUserId = archive.prepare("SELECT id FROM app_users WHERE provider=? AND provider_subject=?").get(identity.provider, identity.provider_subject)?.id as string | undefined;
      }
    }
    const isTrustedPublicFixture = scanId === "public" && id === extensionId && selectedVersion === version && packageDigest === digest;
    if (!isTrustedPublicFixture && !legacyUserId && (!principal.guestToken || principal.userId)) return null;
    binding.privateDb.mockImplementation(accessArchive);
    const product = isTrustedPublicFixture
      ? await getCloudflareScanProduct(id, selectedVersion, scanId, true)
      : await getCloudflareAuthorizedScanProduct(id, selectedVersion, scanId, legacyUserId, principal.guestToken);
    const scan = product?.scan as Record<string, unknown> | undefined;
    if (scan?.id !== scanId || scan?.extension_id !== id || scan?.version !== selectedVersion || scan?.artifact_sha256 !== packageDigest) return null;
    return product;
  } catch {
    return null;
  }
}

const readConfiguredArchive = (selection: Selection, principal?: Principal) =>
  readArchived(selection, principal, true);

afterEach(() => {
  for (const db of opens) { try { db.close(); } catch { /* fixture may already be closed */ } }
  opens.clear();
  binding.privateDb.mockReset();
});

describe("synthetic legacy exact report cutover rehearsal", () => {
  it("serves a previously activated exact public scan but not a candidate or mismatched member", async () => {
    binding.legacyScanDb.mockImplementation(accessArchive);
    expect(await getCloudflarePublishedScanProduct(extensionId, version, "past-public")).toMatchObject({ scan: { id: "past-public", artifact_sha256: digest } });
    expect(await getCloudflarePublishedScanProduct(extensionId, newer, "past-public")).toBeNull();
    expect(await getCloudflarePublishedScanProduct(extensionId, version, "never-published")).toBeNull();
    expect(await getCloudflarePublishedScanProduct(extensionId, version, "wrong-member-hash")).toBeNull();
    expect(await getCloudflarePublishedScanProduct(extensionId, version, "private")).toBeNull();
    expect(await getCloudflarePublishedScanProduct(extensionId, version, "collision")).toBeNull();
    const query = queryLog.find(item => item.sql.includes("release.activated_at") && item.db === archive)!;
    const plan = query.db.prepare("EXPLAIN QUERY PLAN " + query.sql).all(...query.values);
    expect(plan.some(row => String(row.detail).includes("SEARCH member") && String(row.detail).includes("release_id=? AND scan_id=?"))).toBe(true);
    expect(plan.some(row => String(row.detail).includes("SCAN member"))).toBe(false);
  });

  it("only reads source previews for the authorized exact scan and digest, including the archive", async () => {
    binding.legacyScanDb.mockImplementation(accessArchive);
    expect(await getCloudflareSourcePreview(extensionId, version, "past-public", "fixture.txt", digest)).toMatchObject({ content: "omitted by the report reader" });
    expect(await getCloudflareSourcePreview(extensionId, version, "past-public", "fixture.txt", wrongDigest)).toBeNull();
    expect(await getCloudflareSourcePreview(extensionId, version, "collision", "fixture.txt", digest)).toBeNull();
    expect(await getCloudflareSourcePreview(extensionId, version, "", "fixture.txt", digest)).toBeNull();
  });

  it("restores the legacy member and guest through the application reader only when configured", async () => {
    const read = (id: string, user?: string, token?: string) =>
      getCloudflareAuthorizedScanProduct(extensionId, version, id, user, token);
    expect(await read("private", "current-member")).toBeNull();
    binding.legacyScanDb.mockImplementation(accessArchive);
    expect(await read("private", "current-member")).toMatchObject({ scan: { id: "private", artifact_sha256: digest } });
    expect(await read("private", "current-other")).toBeNull();
    expect(await read("private", "legacy-member")).toBeNull();
    expect(await read("guest", undefined, fixtureGuest)).toMatchObject({ scan: { id: "guest" } });
    expect(await read("guest", undefined, "wrong-token")).toBeNull();
    expect(await read("guest", "current-other", fixtureGuest)).toBeNull();
    expect(await read("collision", undefined, fixtureGuest)).toBeNull();
    expect(await read("corrupt", "current-member")).toBeNull();
    expect(await read("public", "current-member")).toBeNull();
    expect(await getCloudflareScanProduct(extensionId, version, "private", true)).toBeNull();
    expect(await getCloudflareAuthorizedScanProduct(extensionId, newer, "private", "current-member")).toBeNull();
  });

  it("does not consult the legacy binding after a primary database error", async () => {
    binding.legacyScanDb.mockImplementation(accessArchive);
    active.close();
    await expect(getCloudflareAuthorizedScanProduct(extensionId, version, "private", "current-member")).rejects.toThrow();
    expect(accessArchive).not.toHaveBeenCalled();
  });

  it("opens only the attested public artifact anonymously, with source previews withheld", async () => {
    const report = await readConfiguredArchive(select("public"));
    expect(report?.scan).toMatchObject({ id: "public", artifact_sha256: digest });
    expect(report?.scan).not.toHaveProperty("artifact_inventory.source_previews");
    expect(await readConfiguredArchive(select("unattested", newer))).toBeNull();
    expect(await readConfiguredArchive(select("private"))).toBeNull();
    binding.privateDb.mockImplementation(accessArchive);
    expect(await getCloudflareScanProduct(extensionId, newer, "unattested", true)).toBeNull();
  });

  it("reconciles the subscriber by provider subject rather than email or account ID", async () => {
    expect(await readConfiguredArchive(select("private"), { userId: "current-member" })).toMatchObject({ scan: { id: "private" } });
    expect(await readConfiguredArchive(select("private"), { userId: "current-other" })).toBeNull();
    expect(await readConfiguredArchive(select("private"), { userId: "legacy-member" })).toBeNull();
  });

  it("allows only the guest's own exact scan and keeps raw fixture tokens out of storage", async () => {
    expect(await readConfiguredArchive(select("guest"), { guestToken: fixtureGuest })).toMatchObject({ scan: { id: "guest" } });
    expect(await readConfiguredArchive(select("guest"), { guestToken: "other-fixture-token" })).toBeNull();
    expect(await readConfiguredArchive(select("guest"), { userId: "current-other", guestToken: fixtureGuest })).toBeNull();
    expect(await readConfiguredArchive(select("private"), { guestToken: fixtureGuest })).toBeNull();
    expect(archive.prepare("SELECT token_hash FROM app_guest_scan_access WHERE job_id='job-guest'").get()?.token_hash).toBe(sessionHash(fixtureGuest));
  });

  it("rejects a mismatched release or digest and refuses corrupted report chunks", async () => {
    const principal = { userId: "current-member" };
    expect(await readConfiguredArchive(select("private", newer), principal)).toBeNull();
    expect(await readConfiguredArchive({ ...select("private"), packageDigest: wrongDigest }, principal)).toBeNull();
    expect(await readConfiguredArchive(select("corrupt"), principal)).toBeNull();
  });

  it("does not consult archive storage when disabled, when the exact ID exists, or when the active read fails", async () => {
    expect(await readArchived(select("public"))).toBeNull();
    expect(await readConfiguredArchive(select("collision"), { guestToken: fixtureGuest })).toBeNull();
    active.close();
    expect(await readConfiguredArchive(select("public"))).toBeNull();
    expect(accessArchive).not.toHaveBeenCalled();
  });

  it("does not enroll exact private report, export or preview URLs in the HTML cache policy", () => {
    const release = `/extensions/${extensionId}/versions/${version}`;
    expect(isPublicRoutePath(`${release}/scans/private`)).toBe(false);
    expect(isPublicRoutePath(`/api${release}/scans/private/export`)).toBe(false);
    expect(isPublicRoutePath(`/api${release}/source`)).toBe(false);
  });
});
