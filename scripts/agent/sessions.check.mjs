import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { statement } from "./sessions.mjs";

test("the owner ends exactly one live site session and preserves saved research", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync("d1/migrations-agent/0001_agent_access.sql", "utf8"));
    const origin = "https://agent-pilot.abscissa.dev";
    const account = crypto.randomUUID();
    const expires = String(Date.now() + 300000);
    db.prepare("INSERT INTO agent_accounts VALUES(?,?,?,?)").run(account, origin, "issuer", "test");
    db.prepare("INSERT INTO agent_reading_list VALUES(?,?)").run(account, "article");
    for (const key of ["a","b"])
      db.prepare("INSERT INTO agent_sessions VALUES(?,?,?,?)").run(key, JSON.stringify([origin,"issuer","client"]), account, expires);
    const query = (...args) => db.prepare(statement(args)).all();
    assert.equal(query("pilot","status")[0].sessions, 2);
    const [{ref}] = query("pilot","list");
    assert.equal(query("production","end",String(ref),account,expires).length, 0);
    assert.equal(query("pilot","end",String(ref),crypto.randomUUID(),expires).length, 0);
    assert.equal(query("pilot","end",String(ref),account,expires).length, 1);
    assert.equal(query("pilot","end",String(ref),account,expires).length, 0);
    assert.equal(query("pilot","status")[0].sessions, 1);
    assert.equal(db.prepare("SELECT * FROM agent_reading_list").all().length, 1);
    assert.throws(() => statement(["pilot","end","1",account,"bad"]));
  } finally { db.close(); }
});
