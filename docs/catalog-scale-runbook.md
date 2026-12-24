# Public catalog scale-out: pinned candidate plans

The initial 250-report cohort is a pilot, not the public product limit. The target is at least **10,000 distinct extensions with complete, independently verified reports**. A catalog listing, candidate plan, queued job or cached report is not proof that this target has been met.

## What this change enables

- `Plan public candidate cohort` is a manual, read-only discovery workflow. It creates a JSON artifact containing 1–10,000 distinct extension IDs and exact version strings, a full scanner build SHA, source and observation metadata, and a SHA-256 reference in the workflow summary.
- A subsequent queue invocation can consume the same SHA-pinned plan at offset 0, 100, 200, and so on. It does not re-fetch a shifting popularity ranking or read every product payload again. A digest mismatch, wrong scanner build, duplicate identity or short batch fails before queue writes.
- A new plan may compare a previous plan. Current Marketplace results and observed Open VSX metadata identify new and changed version strings; unchanged entries remain eligible for idempotent queueing, because a prior plan is not evidence of a completed scan. Cached/ambiguous identity observations remain unknown. A former plan member outside the new ranked list is not removed from publication.
- Existing exact active-publication refresh, trusted holdout, complete analysis, immutable report identity, and activation gates remain unchanged. No new scan schedule or automatic production dispatch is introduced.

## Checkpoint protocol

Use the plan workflow **after** validating that storage and the scan queue are healthy, or for read-only staging discovery. Save the `RUN_ID:SHA256` reference from the workflow summary. This artifact has a 30-day retention policy; if it expires, it cannot be reconstructed from a new moving ranking. Generate a separate plan rather than silently continuing an old offset against different bytes.

When the normal validated queue workflow is ready for a controlled batch, supply `candidate_manifest_ref`, the same scanner SHA, a batch limit of 100 initially and the next verified offset. Keep `cohort_limit` at its intended plan count. Exact active release refresh cannot consume a candidate plan. Bulk queueing still needs an active accuracy-attested release for that scanner build.

A successful queue log includes `candidate_manifest_sha256`, `verification`, and `next_candidate_offset`. Advance the operator checkpoint only when the digest matches and verification is `passed`. If read-back verification is skipped by a quota limit, the next offset remains unchanged. Rerun that same offset after quota recovery; existing queued, running or complete exact release/build jobs are not duplicated. A verified queue window is not a completed scan window. For the final partial window, set the batch limit to the exact remaining count.

A later read-only planning run accepts the earlier pinned reference as `previous_manifest_ref`. Observed release version changes and newly seen IDs are prioritized before unchanged entries. A version string match is not an artifact digest match, so a metadata observation cannot certify a report, repair a reused-version artifact, or reset a scan timestamp.

## Measurable readiness

1. **Planning:** 10,000 distinct case-insensitive extension IDs in a pinned manifest; report observed vs cached/unknown metadata separately.
2. **Queue:** controlled batches with idempotent retry and verified checkpoints, using writable scan storage, a matching indexed job identity lookup, and bounded worker dispatch. Confirm no queue claim 503s and keep capacity headroom before each expansion.
3. **Analysis:** all required analyzer providers complete against exact downloaded artifact digests and the trusted scanner build. Count complete reports by distinct extension ID, not by jobs, historical versions, or manifest length. Diagnose exhausted retries rather than endlessly requeueing failed versions.
4. **Serving:** at least 10,000 distinct report-backed extensions visible through the public registry, exact report routes and workspace add/monitor flows. Independently verify search, latest version, report provenance, and private report authorization. Preserve historical releases and payloads; verify rollback.
5. **Incremental maintenance:** track newly published releases and content changes independently of the report scan timestamp. Reuse unchanged report evidence only after exact artifact/build/policy validation; never label a stale report as recently scanned.

The current recovery workflow still targets 250 active members and requires all their scans to be recent. Increasing that fixed number to 10,000 without redesigning maintenance would reproduce the daily scan-capacity loop. Replacing it with per-release observation, targeted scans and a validated immutable publication generation remains a distinct follow-up. In particular, a prior candidate manifest is not an attestation and does not permit weakening completeness, freshness or accuracy gates. The eventual release monitor can consume the Open VSX [version changes feed](https://github.com/eclipse-openvsx/openvsx/wiki/Registry-Changes-Feed) with a persisted cursor instead of polling every extension; Marketplace observation needs its own bounded source strategy.
