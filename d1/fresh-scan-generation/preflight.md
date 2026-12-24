# Read-only fresh generation operator preflight

This is an offline inventory and parity-planning entry point. It never contacts Cloudflare, exports data, creates or writes a target database, changes a binding, provisions billing, enables object writes, or authorizes a cutover.

## Inputs

Only after the owner explicitly approves the scope of a local export, an authorized operator can provide three distinct existing SQLite snapshots (not SQL text dumps):

1. The current writable scan-data database snapshot.
2. The existing historical registry/legacy scan database snapshot.
3. An empty fresh metadata database initialized with ordinary application schema migrations and the reviewed fresh-generation indexes.

The snapshots can contain private account/session/team/job metadata. Store them in an access-restricted local workspace, never upload or share them, never include them in logs or Git. This tool outputs only table names, counts and rollback integrity fingerprints, never emails, account IDs, scan IDs, token hashes, report bodies or source code contents.

```sh
node scripts/plan-fresh-scan-generation.mjs \
  --previous /authorized/local/current.sqlite \
  --legacy /authorized/local/historical.sqlite \
  --fresh /authorized/local/fresh-empty.sqlite
```

All three files must already exist and resolve to different paths. The CLI opens them read-only and enables SQLite query-only mode. If a blocker is found, output is `BLOCKED` and exit code 2. `READY_FOR_OPERATOR_REVIEW` means only that these preflight checks passed; `activation_authorized` is always false.

Test entirely synthetic data with `npm test -- scripts/plan-fresh-scan-generation.test.mjs`.

## What to resolve

- **Tables and constraints:** unknown `app_*` tables require explicit classification. Compare target columns/defaults, primary keys, unique indexes and foreign keys; missing or newly stricter constraints, nonempty target rows or unavailable FK checks block copying. Do not reconstruct schema with CREATE TABLE AS SELECT.
- **Report/job collisions:** overlapping stable IDs require explicit reconciliation. Matching metadata alone does not prove identical payload or entitlement. Preserve already issued IDs and refuse ambiguous mapping.
- **Access:** match historical subscribers by provider + subject only; count every unmatched or ambiguous identity. Preserve guest ACL hashes and current account state without treating an old email as current identity.
- **Queue:** record queued/running counts. Stop new current writer intake only when an approved cutover is scheduled; current running jobs must finish or be explicitly reconciled. Do not revive historical writer jobs.
- **Rollback:** record physical database identities and exact deployed release/snapshot pointers separately in an authorized operator record. Verify the preflight's current active release identity and ordered manifest SHA-256 against the cutover source; its expected and actual membership must agree, with exact artifact identity and valid accuracy attestation. Keep both historical datasets read-only and intact.

## Go/no-go after isolated staging rehearsal

These are conservative engineering gates, not guarantees of provider limits:

- Current account/session/team/workspace and release membership metadata counts/digests match exactly; zero unresolved ACLs, unexplained collisions or FK violations. Validate old report and preview digests, exact export/CLI/public/authorized/guest paths, and zero body reads on denial.
- Rehearse actual fresh metadata import and exact source pointers on isolated staging. Measure the post-copy footprint plus 10k representative report metadata; aim below 350 MB for a 500 MB database (30% buffer for ongoing history/metadata), and keep daily reads/writes under 80% of verified account quotas.
- On at least 100 representative staged artifacts, record raw and gzip sizes, p95 write/read-back latency, Worker CPU and object request counts. Under the current 16 MiB report codec bound, budget retained objects below 8 GB if the applicable R2 free allowance is 10 GB. Target p95 Worker CPU below 8 ms if running on a 10 ms free budget; otherwise stage compression on scanner compute and revalidate bytes before committing metadata. No account/billing/credential setup without explicit approval.
- Do not enable new production writes until staging passes and an operator approves provisioning/cutover. Keep archive readers and prior active publication pointer available; abort before any mutation if data/ACL parity fails.
- A rollback before accepting new writes may retain the old writer binding. After fresh-generation account or scan writes occur, stopping new writes is safe; switching the metadata binding back without reconciling the delta is not. Preserve/replay verified metadata changes or keep the fresh generation readable while rolling back code; never erase committed history.

The current two full historical databases are evidence archives, not spare writable capacity.
