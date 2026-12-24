# Private SQLite archive on Workers Free — capacity rehearsal

Status: **local synthetic rehearsal only**. No namespace, binding, Worker export, deployment, production route, flag, external account or live write is introduced. Existing D1 and R2 paths are unchanged.

## Why this is worth testing

Both existing scan D1 databases reached their storage limit. One fresh 500MB D1 database was created for staging, leaving one spare database slot. Keeping the old data intact while placing all full evidence in these two slots cannot accommodate the measured 10,000-report workload. R2 would be preferable for longer retention but its account activation requires metered billing, which is not approved. The free KV allowance (1GB account-wide, 1,000 unique key writes/day, eventually consistent) is smaller than the measured archive; 50,000 objects alone require at least 50 write-days. AWS Amplify is not a substitute for the evidence storage or scanner compute, and no separate paid/free-trial account is assumed.

Current official [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [limits](https://developers.cloudflare.com/durable-objects/platform/limits/) list SQLite-backed objects on Workers Free: 5GB account-wide SQLite storage, 1GB per object, 100,000 requests/day, 13,000 GB-s/day, 5 million rows read/day and 100,000 rows written/day; each SQLite row can be at most 8MB. The adapter reserves at most 250MB of physical data per shard across 16 shards (4GB total), and only 200MB of compressed payload per shard (3.2GB overall). Existing account DO storage must be checked and budgeted before any provisioning; included free allowances do not prove this account has the remaining capacity. DO daily row limit exhaustion can stop availability until reset, including initialization on a new isolate; neither additional shards nor retries evade account limits. [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [DO ID API](https://developers.cloudflare.com/durable-objects/api/id/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/), [Worker limits](https://developers.cloudflare.com/workers/platform/limits/).

## Exact fixture results

Run with Node supporting built-in SQLite: `node scripts/benchmark-durable-report-object-storage.mjs 100`.
The deterministic workload produces 100 different synthetic 585KB reports (2,000 files, 150 findings, 300 dependencies each) plus four 8KiB previews per report. No customer or production report export is involved.

| Measured / projected | Value |
| --- | ---: |
| Reports / objects written locally | 100 / 500 |
| Mean raw / gzip payload per report including four previews | 585,037 / 154,574 bytes |
| Measured gzip / physical SQLite bytes | 15,457,379 / 16,097,280 |
| Physical overhead | 4.14% |
| Largest sampled shard payload / physical size | 1,755,806 / 1,806,336 bytes |
| Linear single-release 10k payload / physical model | 1.546 / 1.610 GB |
| Linear worst sampled shard physical model | 181 MB (not a distribution guarantee) |
| Separate 10k D1 compact metadata fixture | 51,109,888 bytes |
| Local stage calls / SQL statements / rows returned / logical changed rows | 1,500 / 5,112 / 2,000 / 1,016 |
| Local full verification reads / rows returned | 500 / 500 |
| Local Node p95 encode / stage / read+verify per five objects | 48.82 / 104.89 / 14.03 ms |

The last three timings are local elapsed times, not Workerd CPU timings, network latency, actual billed row counts, or an SLA. Physical storage depends on actual artifact sizes, shard skew, SQLite page/index overhead, revisions and existing account usage. Chunked objects add rows. The 10k single-release model is not a guarantee of long-term historical retention. Local Node SQLite tests cover immutable writes, exact retry, chunked large reports, wrong shard, readback integrity, partial transaction rollback, missing ledger, physical/payload overflow and sync failure. Workerd execution is still required before real staging. 

A single naive 10k wave would require at least 150k stage RPCs beyond the free request cap. Instead, target an initial maximum of 1,000 reports/day only after the 100-report pilot proves actual quotas and concurrency. The fixture model is 15k stage + 5k verify RPCs/day, ~10k logical changed rows/day plus initialization/chunking, and 25k returned rows including verify. These are not Cloudflare billed row counts. At 128MB and one second active duration per separately billed request, 20k requests would be 2,560 GB-s/day; actual active-duration/concurrency metering must be measured. Scan compute, D1 indexing, and genuine user reads are separate costs. Use explicit daily budgets, monitor remaining headroom, stop consumption rather than retry storage-full/quota failures and retain existing verified publication. The account-wide budget is shared with other DOs.

## Private archive contract

- Keep the existing content-addressed gzip marker and verify raw and compressed checksums. The digest is not an access credential. D1 owns access checks, exact version identity, report and preview pointers, visibility and publication eligibility.
- The adapter uses named immutable digest shards, private RPC-only objects, ordered 2MiB chunks for large payloads and one SQLite transaction for the object plus capacity ledger. Verify physical and logical budgets both before and inside the write; failures must roll back. Do not overwrite existing bytes, even with a valid alternative gzip encoding. Sync durable storage and read back exact evidence before the caller commits its D1 marker. Reads must remain available when application guardrails reject new writes; the provider's account quota is a different limit.
- Future private endpoint or operator reader must bind the exact authorized report identity before requesting a specific object. No generic public object-key route, cross-account access or public upload. Old D1 and candidate archives stay readable and unchanged. New archive routing must use an explicit generation/backend configuration and never silently fall back to a different storage backend.
- Retention is intentionally append-only in the rehearsal. No automatic deletion, GC, history migration or rollover. Cloudflare's 30-day point-in-time recovery is not an independent backup and restores a live object; design a verified authorized export/restore and retention protocol before any replacement of historical records. Full archive growth eventually needs retention/account capacity or explicitly approved R2. 
- Do not expose raw evidence through public static assets. The existing per-release full + summary static asset pattern would emit 20,001 assets for 10,000 releases before other assets, beyond the Workers Free 20,000 static asset limit. Use compact attested public registry metadata or exact indexed public projections; keep private evidence on demand after access checks.

## Safe next stage

1. Read account DO totals/remaining free quotas and confirm SQLite-backed DOs can be provisioned without activating metered billing. No account changes follow from these docs.
2. Independently review this adapter and run tests in Workerd against a disposable SQLite-backed local object. Validate compatibility flags, actual API types, crypto/gzip memory/CPU and invocation size. Workers Free has a tight 10ms CPU limit; do not assume local Node compression latency fits. Plan prepared compression from scanner and offload verified decompression to the private archive where possible.
3. Obtain explicit authorization for a separate staging namespace/binding; establish a non-public, authenticated API and D1 generation/backend routing, no production flag. Run 100 synthetic staged reports, measuring actual D1 and DO reads/writes, physical shard distribution, active duration, CPU, errors, exact readback including a large-report chunk and one preview, access isolation and outage recovery.
4. Only if those checks pass, independently approve bounded real staged batches, 10k current distinct extension target across both marketplaces, and a separate publication proof. Preserve scan timestamps; versions or unverified identity changes require fresh scans, unchanged artifacts can reuse exact validated attestations under the existing conservative rules. Continue to enforce accuracy/coverage gates, no relabeling freshness or claiming 10k before independently verified publication.

No implementation here calls a cloud endpoint, creates a DO, changes deployment, or touches a live scan queue.
