import { beforeEach, expect, it, vi } from "vitest";
import { testDatabase } from "./testDatabase";

let fixture: ReturnType<typeof testDatabase>;
vi.mock("../cloudflarePrivate", () => ({ privateDb: () => fixture.binding }));
const authorizedReport = vi.hoisted(() => vi.fn());
vi.mock("../cloudflareDeepScan", () => ({ getCloudflareAuthorizedScanProduct: authorizedReport }));
vi.mock("./validation", () => ({
  parseSelection: (items: unknown) => items,
  resolveSelection: async (items: {extension_id: string}[]) => items.map(item => ({ ...item, version: "1.2.3", registry: "vs-marketplace" })),
}));
import { createBatch, getBatch, getUsage, listBatches, retryItem } from "./repository";
const selection = [{ extension_id: "example.test" }, { extension_id: "example.other" }];
const submit = (key: string, owner = "alice") => createBatch(owner, key, selection);
beforeEach(() => { fixture = testDatabase(); });

it("returns report links and verdicts only from the batch owner's authorized scan", async () => {
  const { id, items } = await submit("report-link");
  const scanId = "private-report";
  const jobId = fixture.db.prepare("SELECT scan_job_id FROM app_scan_batch_attempts WHERE batch_item_id=?").get(items[0].id)?.scan_job_id;
  fixture.db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,'hash','{}','t')")
    .run(scanId, jobId, "example.test", "1.2.3");
  fixture.db.prepare(`UPDATE app_scan_batch_items SET status='completed',analysis_status='complete',report_status='ready',scan_id=? WHERE id=?`)
    .run(scanId, items[0].id);
  authorizedReport.mockResolvedValueOnce({ scan: { decision: "block", verdict: "malicious" } });
  const result = await getBatch("alice", id);
  expect(result.items[0]).toMatchObject({
    decision: "block", verdict: "malicious",
    report_url: `/extensions/example.test/versions/1.2.3/scans/${scanId}`,
  });
  expect(authorizedReport).toHaveBeenCalledWith("example.test", "1.2.3", scanId, "alice");
});

it("deduplicates concurrent submissions without charging or queueing twice", async () => {
  const [one, two] = await Promise.all([submit("request-1"), submit("request-1")]);
  expect(one.id).toBe(two.id);
  expect(one.items).toMatchObject([{ version: "1.2.3", status: "reserved" }, { position: 2 }]);
  expect(await getUsage("alice")).toMatchObject({ used: 1, limit: 3 });
  expect(fixture.db.prepare("SELECT * FROM app_scan_jobs").all()).toHaveLength(2);
  await expect(createBatch("alice","request-1",selection.slice(1))).rejects.toMatchObject({status:409});
  await expect(submit("")).rejects.toMatchObject({status:400});
});

it("reserves the final daily allowance once and resets at UTC midnight", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(new Date("2026-12-16T23:59:59Z"));
    await submit("first");
    await submit("second");
    const results = await Promise.allSettled([submit("third"), submit("fourth")]);
    expect(results.filter(r => r.status === "rejected")).toMatchObject([{reason:{status:429}}]);
    expect(await getUsage("alice")).toMatchObject({used:3,reset_at:"2026-12-17T00:00:00.000Z"});
    expect((await listBatches("alice")).batches).toHaveLength(3);
    expect((await submit("first")).id).toBeTruthy();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    expect(await getUsage("alice")).toMatchObject({used:0});
    await submit("next-day");
    expect(await getUsage("alice")).toMatchObject({used:1});
  } finally { vi.useRealTimers(); }
});

it("rolls back the batch and charge when any item fails to persist", async () => {
  fixture.db.exec("CREATE TRIGGER break_second BEFORE INSERT ON app_scan_batch_items WHEN NEW.position=2 BEGIN SELECT RAISE(ABORT,'test failure'); END");
  await expect(submit("bad")).rejects.toThrow();
  expect(await getUsage("alice")).toMatchObject({used:0});
  expect((await listBatches("alice")).batches).toEqual([]);
});

it("isolates history, reads and retries by owner", async () => {
  const batch = await submit("same");
  const other = await submit("same","bob");
  expect(other.id).not.toBe(batch.id);
  expect((await listBatches("bob")).batches).toMatchObject([{id:other.id}]);
  await expect(getBatch("bob",batch.id)).rejects.toMatchObject({status:404});
  await expect(retryItem("bob",batch.id,batch.items[0].id,1)).rejects.toMatchObject({status:404});
  await expect(retryItem("alice",batch.id,batch.items[0].id,1)).rejects.toMatchObject({status:409});
});

it("only reopens a failed item once per attempt and never charges for retries", async () => {
  const {id,items} = await submit("retry");
  const item = items[0].id;
  fixture.db.exec("UPDATE app_scan_batches SET status='partial',completed_items=1,failed_items=1,finished_at='t'");
  fixture.db.exec("UPDATE app_scan_batch_items SET status='completed',analysis_status='complete' WHERE position=2");
  fixture.db.exec("UPDATE app_scan_batch_items SET status='failed',attempt_count=1,error_code='scan_failed' WHERE position=1");
  fixture.db.exec("UPDATE app_scan_batch_slots SET attempt_id=NULL,reserved_at=NULL,lease_expires_at=NULL,lease_token=NULL WHERE slot_id=1");
  const retry = () => retryItem("alice",id,item,1);
  const results = await Promise.allSettled([retry(),retry()]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  expect(await getBatch("alice",id)).toMatchObject({status:"running",failed_items:0,items:[
    {status:"reserved",attempt_count:2},{status:"completed"}]});
  fixture.db.exec("UPDATE app_scan_batch_items SET status='failed',attempt_count=3 WHERE position=1");
  await expect(retryItem("alice",id,item,3)).rejects.toMatchObject({status:409});
  expect(await getUsage("alice")).toMatchObject({used:1});
});
