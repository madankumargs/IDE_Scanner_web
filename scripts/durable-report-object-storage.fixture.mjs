import { DatabaseSync } from "node:sqlite";
import { createDurableReportShard, createDurableReportBucket } from "./durable-report-object-storage.mjs";

/** Local SQLite implementation of the private DO storage contract. No cloud calls. */
export function createSqliteDurableArchiveFixture(options = {}) {
  const shards = new Map();
  const metrics = { rpcRequests: 0, queries: 0, rowsReturned: 0, rowsChanged: 0, syncs: 0 };
  let rejectSync = false;
  let rejectWrite = null;

  function getShard(name) {
    let fixture = shards.get(name);
    if (fixture) return fixture;
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    const size = () => Number(db.prepare("PRAGMA page_count").get().page_count) * Number(db.prepare("PRAGMA page_size").get().page_size);
    const sql = {
      get databaseSize() { return size(); },
      exec(statement, ...params) {
        metrics.queries++;
        if (rejectWrite && rejectWrite.test(statement)) throw new Error("Injected SQLite write failure.");
        const values = params.map(param => param instanceof ArrayBuffer ? Buffer.from(param) : param);
        const stmt = db.prepare(statement);
        let output = [];
        if (/^\s*SELECT\b/i.test(statement)) {
          output = stmt.all(...values);
          metrics.rowsReturned += output.length;
        } else {
          const result = stmt.run(...values);
          if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(statement)) metrics.rowsChanged += Number(result.changes);
        }
        return { toArray: () => output };
      },
    };
    const storage = {
      sql,
      transactionSync(callback) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = callback();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      async sync() {
        metrics.syncs++;
        if (rejectSync) throw new Error("Injected durability sync failure.");
      },
    };
    const archive = createDurableReportShard(storage, name, options);
    const rpc = {
      async readReportObject(key) {
        metrics.rpcRequests++;
        return archive.readReportObject(key);
      },
      async putReportObject(key, body) {
        metrics.rpcRequests++;
        return archive.putReportObject(key, body);
      },
    };
    fixture = { db, storage, archive, rpc, size };
    shards.set(name, fixture);
    return fixture;
  }

  const namespace = { getByName: name => getShard(name).rpc };
  return {
    bucket: createDurableReportBucket(namespace),
    namespace,
    shards,
    metrics,
    getShard,
    failSync(value = true) { rejectSync = value; },
    failWrites(pattern) { rejectWrite = pattern; },
    close() { for (const { db } of shards.values()) db.close(); },
  };
}
