# Read-only fresh generation operator preflight

This is an offline inventory and parity-planning entry point. It never contacts Cloudflare, exports data, creates or writes a target database, changes a binding, provisions billing, enables object writes, or authorizes a cutover.

## Inputs

Only after the owner explicitly approves the scope of a local export, an authorized operator can provide three distinct existing SQLite snapshots (not SQL text dumps):

1. The current writable scan-data database snapshot.
2. The existing historical registry/legacy scan database snapshot.
3. A fresh metadata database initialized with ordinary application schema migrations and the reviewed fresh-generation indexes. It must be empty apart from the two exact idle `app_scan_batch_slots` schema seeds, when migration 0021 exists.

The snapshots can contain private account/session/team/job metadata. Store them in an access-restricted local workspace, never upload or share them, never include them in logs or Git. This tool outputs only table names, counts and rollback integrity fingerprints, never emails, account IDs, scan IDs, token hashes, report bodies or source code contents.

```sh
node scripts/plan-fresh-scan-generation.mjs \
  --previous /authorized/local/current.sqlite \
  --legacy /authorized/local/historical.sqlite \
  --fresh /authorized/local/fresh-empty.sqlite
```

All three files must already exist and resolve to different paths. The CLI opens them read-only and enables SQLite query-only mode. If a blocker is found, output is `BLOCKED` and exit code 2. `READY_FOR_OPERATOR_REVIEW` means only that the complete ordinary schema and these preflight checks passed; `activation_authorized` is always false. CLI verification always loads the reviewed ordinary migration definitions into a separate in-memory schema and compares both current and fresh independently. Matching incomplete subsets are not readiness. Only synthetic library fixtures may explicitly opt into `{schemaMode:"core_fixture"}`, which returns `CORE_FIXTURE_ONLY` when clean, never full-schema readiness.

Test entirely synthetic data with `npm test -- scripts/plan-fresh-scan-generation.test.mjs`.

## What to resolve

- **Tables and constraints:** inventory all non-SQLite-internal tables, including registry and feedback tables. Unknowns (including provider-managed tracking tables, if present) block review rather than being silently copied or ignored. Compare both current and fresh against all checked-in ordinary migrations independently, and compare columns/defaults, table definitions (including CHECK, COLLATE and STRICT), primary keys, unique-index expressions/collations/order and foreign keys. A nonempty target blocks except for the two exact idle schema-initialized batch slots (same default timestamp, no lease fields). Do not reconstruct schema with CREATE TABLE AS SELECT.
- **Report/job collisions:** overlapping stable IDs require explicit reconciliation. Matching metadata alone does not prove identical payload or entitlement. Preserve already issued IDs and refuse ambiguous mapping.
- **Access:** match historical subscribers by provider + subject only; count every unmatched or ambiguous identity. Preserve guest ACL hashes and current account state without treating an old email as current identity.
- **Queue:** record current and historical queued/running counts, batch items, attempts and occupied slots. Stop intake only when authorized. Current queued or running jobs, unknown current job statuses outside the explicit queued/running/complete/failed contract, nonterminal batches/attempts, occupied slots and unexpected slot configuration block until reconciled. Expired leases are not safe to replay. Historical writer jobs and leases remain archive-only.
- **Rollback:** record physical database identities and exact deployed release/snapshot pointers separately in an authorized operator record. Verify the preflight's current active release identity and ordered manifest SHA-256 against the cutover source; its expected and actual membership must agree, with exact artifact identity and valid accuracy attestation. Keep both historical datasets read-only and intact.

## Explicit full-schema disposition

A classification describes the *proposed* treatment, not permission to export, copy, invalidate, publish, notify or change an account. If sensitive state is populated, the planner records only table/count-level operator-review blockers. No flags bypass those blockers. Keep historical sources read-only; only the current writable generation supplies authoritative current account/control state.

| Tables | Proposed disposition and prerequisites |
| --- | --- |
| `app_team_state` | Current workspace JSON can contain channel targets, invitations, schedules/digests and delivery settings even when relational delivery rows are empty. Nonempty state always requires an operator disposition; never parse or print private JSON in preflight or replay outbound configuration from history. The Cloudflare notification-channel implementation can store Jira API tokens in the target JSON (unlike the encrypted Supabase branch); the generic migration planner must not copy or re-encrypt those credentials. |
| `app_team_badges` | Preserve exact current token, private/public visibility, revocation, team and release/artifact references only after explicit operator review; no token rotation, visibility change or historical reactivation. |
| `app_admin_members` | Current admin ACL only; exact user ID, role and active flag. Require operator review. Never inherit historical admin roles or infer roles from email. |
| `app_admin_audit` | Preserve current immutable audit records and historical source, authorized retention/access review; no regenerated audit entries or replay. |
| `app_admin_incidents` | Preserve current acknowledgement and notification/deduplication state; operator settles pending/sending notifications before cutover. Never replay historical incidents. |
| `app_admin_sso_tickets`, `app_oauth_authorization_codes`, `app_email_auth_codes`, `app_email_auth_challenges` | One-time credentials; explicitly decide drain/expire/invalidate with authorized operator. Never revive used/expired codes or copy historical challenges. SSO tickets are consumed by DELETE RETURNING, OAuth codes by a one-time used-at update. |
| `app_oauth_clients` | Preserve current registered clients and exact redirect policy; authorized review before moving identity-bound OAuth state. |
| `app_oauth_access_tokens`, `app_oauth_refresh_tokens`, `app_sessions`, `app_team_invitations` | Credential/grant scope: preserve exact current hashes, resource/scopes, expiry, used/revoked status and stable user/team/client references **only if explicitly approved**; otherwise settle/invalidate with a separately approved user-impact plan. Historical tokens must never be accepted as current. |
| `app_workspace_api_keys` | Current team-scoped credentials; preserve key ID, hash, scopes, expiry/revocation and creator reference only after operator approval. No new keys, raw keys, copied secrets or privilege expansion. |
| `app_api_key_usage` | Current usage accounting by existing key ID/day; preserve reporting/retention policy, not credentials. Do not synthesize missing keys or treat missing history as zero. Orphaned current key IDs need an explicit retention decision rather than re-creating credentials. |
| `app_agent_reports`, `app_agent_report_chunks` | Opaque agent evidence, separate from extension scan metadata. Retain current and historical bodies/chunks unchanged. Nonempty state in either source blocks until authorized storage/read-path parity is specified. The current agent report reader uses privateDb; it does not automatically read both historical bindings. |
| `app_analytics_events` | User/session-linked telemetry: retention/access review before copying current records. Archive history read-only under approved retention; no raw telemetry export. |
| `app_analytics_limits` | Preserve current rate-limit windows/counters or let them expire under an explicit operator plan; no accidental reset or legacy recreation. |
| `app_blog_posts` | Current authoritative published/draft content, stable slug, version and timestamps; review private drafts/retention; no republish action. |
| `app_llm_pricing`, `app_llm_usage` | Preserve current configuration and usage/pricing snapshots exactly, retain history under existing retention policy. Do not recalculate past cost, issue charges or change billing. |
| `app_product_facts` | Current fact revisions, approvals, withdrawal and expiry; operator review; no reapproval or publishing. |
| `app_quality_cases`, `app_quality_reviews` | Preserve current exact-report judgments and append-only review history after authorized rationale/access review. Verify report ID + extension/version, case-to-review pointer, physical case FK. |
| `app_report_notices` | Preserve current correction/withdrawal and revision for exact scan ID + extension/version + artifact SHA-256. Resolve each to exactly one current or archived report; no correction dropped or replayed as an approval. |
| `app_social_posts` | Retain current drafts, approval hashes, schedules, remote identifiers, attempt/lease state. Operator reconcile pending/processing/publishing/unknown state; do not resume or retry external publishing from a historical snapshot. |
| `app_scan_batches`, `app_scan_batch_items`, `app_scan_batch_attempts` | Preserve current IDs, owner/idempotency state, exact item/current-attempt/scan/job links and terminal records only after queue reconciliation. Never restart historical attempts or infer current ownership. |
| `app_scan_batch_usage` | Preserve exact current UTC per-user usage/bonus counters; no quota reset or historical user-ID remap. |
| `app_scan_batch_slots` | Fresh target must contain exactly slot IDs 1 and 2, all four lease fields null, same valid default SQLite UTC timestamp, exact 0021 table definition. Do not copy claimed or custom slots; current active/custom configuration needs operator reconciliation. |
| `feedback_submissions` (also historical `app_feedback_submissions`) | Retain private messages/contact/status in source, explicit operator retention review for current rows. Current feedback route uses Supabase service data; do not infer D1 history is automatically routed or resend old feedback. |
| `registry_sections`, `registry_section_chunks`, `registry_product_chunks`, `registry_publications`, `registry_publication_state`, `registry_section_chunks_v2`, `registry_product_chunks_v2` | Public registry generations/pointers stay separate from fresh private metadata. Preserve historical rows as read-only archive; nonempty current scan-data registry tables require operator determination of authoritative binding. Verify actual ABSCISSA_REGISTRY and historical source IDs; classification does not install read routing or promote an old publication. |

### Dependency and cutover order

- Preserve identity first: current `app_users` stable IDs, provider + subject, profiles and current team creator/member roles. Current teams precede team-state, badges, delivery and invitation records; credentials depend on those same users/teams. OAuth clients and users precede token/code rows if (and only if) an approved policy permits them.
- Jobs precede subscribers/events and report metadata. Existing scan IDs, artifact SHA-256, source generation and exact report/preview digests remain immutable. Release manifest members depend on exact reports and release pointers. Guest ACL hashes and subscriber links must remain tied to the same job and owner/subject, not a matching email.
- Current batch owners/jobs/reports precede batch attempt/report links. Items and attempts have a circular composite FK on current_attempt_id; a staged import needs a transaction with checked deferred FK ordering or an explicitly verified temporary null pointer restored before commit. Never disable constraints, rewrite IDs or leave a partial pointer. Verify exact counts, item extension/version, current attempt number/identity, linked job/report artifact digest and current-owner subscriber ACL, quota counters and zero current active leases. The relational batch schema lacks report registry/target-platform identity; a valid link is not proof of the exact artifact. Nonempty report links or job target-platform metadata require a separate staged report identity parity decision, never report-body inspection in this preflight.
- Quality reviews depend on their cases; case-to-last-review and report-notice links are also logical references without a report FK, so the planner checks exact identities rather than assuming FK checks cover them. Workspace key usage depends logically on key ID; historical billing/telemetry rows are not authentication authorities.
- Archive each old source unchanged. A preflight READY_FOR_OPERATOR_REVIEW is not an approved copy order or guarantee of route/binding parity. Historical credentials, admin memberships, old registry pointers and scheduled external actions must not be reactivated from archives.

## Go/no-go after isolated staging rehearsal

These are conservative engineering gates, not guarantees of provider limits:

- Current account/session/team/workspace and release membership metadata counts/digests match exactly; zero unresolved ACLs, unexplained collisions or FK violations. Validate old report and preview digests, exact export/CLI/public/authorized/guest paths, and zero body reads on denial.
- Rehearse actual fresh metadata import and exact source pointers on isolated staging. Measure the post-copy footprint plus 10k representative report metadata; aim below 350 MB for a 500 MB database (30% buffer for ongoing history/metadata), and keep daily reads/writes under 80% of verified account quotas.
- On at least 100 representative staged artifacts, record raw and gzip sizes, p95 write/read-back latency, Worker CPU and object request counts. Under the current 16 MiB report codec bound, budget retained objects below 8 GB if the applicable R2 free allowance is 10 GB. Target p95 Worker CPU below 8 ms if running on a 10 ms free budget; otherwise stage compression on scanner compute and revalidate bytes before committing metadata. No account/billing/credential setup without explicit approval.
- Do not enable new production writes until staging passes and an operator approves provisioning/cutover. Keep archive readers and prior active publication pointer available; abort before any mutation if data/ACL parity fails.
- A rollback before accepting new writes may retain the old writer binding. After fresh-generation account or scan writes occur, stopping new writes is safe; switching the metadata binding back without reconciling the delta is not. Preserve/replay verified metadata changes or keep the fresh generation readable while rolling back code; never erase committed history.

The current two full historical databases are evidence archives, not spare writable capacity.
