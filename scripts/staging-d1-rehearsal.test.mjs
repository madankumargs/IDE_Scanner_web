import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("staging rehearsal regenerates exact SQL and verifies isolated schema, ACLs and archive identity", () => {
  const out=execFileSync(process.execPath,[fileURLToPath(new URL("./staging-d1-rehearsal.mjs",import.meta.url)),"check"],{encoding:"utf8",timeout:15000});
  const result=JSON.parse(out);
  expect(result).toMatchObject({
    sql_snapshot_bytes_match:true,
    fixture_expected_match:true,
    foreign_key_violations:0,
    metrics:{application_tables:49,registry_tables:7,batch_slots:2,reports:6,dispatchable_jobs:0,subscriber_entitled:2,subscriber_denied:0,guest_entitled:1,guest_wrong_token:0},
    pointer_checks:{verified:4,mismatched_generation_denied:4,corrupt_digest_denied:4},
    core_preflight:{status:"CORE_FIXTURE_ONLY",schema_scope:"core_fixture_only",full_schema_verified:false,activation_authorized:false,blocker_count:0},
  });
});
