# Current exact gate read boundaries

The gate is a decision about the requested exact public extension release, not a badge, historical report, or private scan. Single HTTP gate, bulk gate and versioned MCP use the same current attested D1 publication. A versionless MCP query is unreviewed and asks for the exact installed version, even if a summary badge says allow.

Each request pins one generation and its accuracy-attested header. Reads bind that generation ID and normalized extension key, never a later independently read generation. Single/MCP rechecks the active pointer **after** the exact current notice identity/status is resolved. Bulk deduplicates normalized extension+exact version, preserves input order and casing, runs at most four concurrent checks, and rechecks the active pointer **after all** notice lookups. An unavailable attestation, mixed generation, failed budget, or pointer switch returns no bulk policy result; earlier positives are discarded. HTTP gate responses are not cached. Proven absence under the same pinned generation is unreviewed (or fail-on-unreviewed), never pass.

## Bounded query/accounting shape

| Application budget (per request) | Single / MCP | Bulk (<=200 inputs) |
|---|---:|---:|
| Cumulative payload byte reservation, plus fixed identity/notice charges | 2,560,000 | 6,000,000 |
| Returned-row reservation | 80 | 1,200 |
| Query reservation | 8 | 500 |
| Concurrent distinct lookups | 1 | 4 |

A gate-specific indexed SQL CTE reads at most two compact metadata chunks plus one overflow row; before returning bytes, SQL computes the bounded row count and **UTF-8 byte length** (not character count) and suppresses every payload when the envelope exceeds the request's current reservation. Compact payload cap is 128,000 bytes, per-row byte cap 80,000. Query, row and byte reservations are synchronous before asynchronous D1 reads; no concurrent lookup can borrow already reserved headroom. Returned row accounting includes a fixed upper charge for the bounded exact notice identity/status query and active pointer recheck. JSON/row protocol framing is not an exact billable payload measure; result row/field counts and lengths are bounded independently. 

Only single/MCP may read old active-generation inventory or an exact old product when needed. Both compatibility reads share the **same** 2.56 MB request cap, not a per-read allowance; they are indexed to the pinned generation, at most 32 contiguous <=80,000-byte chunks plus overflow sentinel. No historical, raw Supabase, live marketplace, caller private, or static mirror fallback is permitted for a positive result. Bulk uses compact metadata only; an unindexed active generation is unavailable, and a missing relationship proof cannot pass. Older inventory can omit explicit registry, nested artifact identity, platform or analyzer evidence; it may therefore correctly be incomplete even if a matching historical product exists. No source is inferred from the current catalog or copied to manufacture a positive. The new indexed attested generation remains authoritative. No bulk compatibility fanout. 

These are application request-shape limits and synthetic tests, **not** actual Cloudflare billed SQL rows, subrequests, CPU duration, memory or account quota measurements. SQLite may read rows/indexes in addition to returned rows; CPU may still exceed the free Worker limit for a legitimate request. Measure actual hosted limits on staging separately before calling this product scale ready. No production data mutation, import, policy activation or live calls were made.

## Relationship evidence

New metadata derives compact counts only from matching exact attested public product plus independently consistent inventory. Duplicate/contradictory identity or decisions cannot silently overwrite; explicit negative identity/provider/coverage survives projection, including raw inventory status, failed provider/error count and incomplete required-provider evidence even if the matching product says Allow. Missing raw markers do not synthesize affirmative completion. A resolved acquisition must match declared child ID, explicit resolved child ID, exact version and artifact SHA256. Scanner status `scanned` is acquisition evidence, **not a child completed/current ALLOW attestation**. All declared related extensions therefore require separate human review in this gate until independent current policy proof is available; this is not a claim of malicious content. An explicit empty declaration/resolution list can clear the relationship check; missing or ambiguous relationship evidence cannot. No arbitrary child fanout. Existing notices, corrections, withdrawn, mismatched and unavailable statuses block approval.
