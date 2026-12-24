# Cloudflare notification target storage

Cloudflare workspace notification channels and new delivery rows use an explicit
`gr-target:v1.<iv>.<tag>.<ciphertext>` envelope. The existing
`MONITORING_ENCRYPTION_KEY` derives the same AES-256-GCM key as the existing
Supabase target format; each new target has a random nonce. Native scheduled
Worker calls use their explicit environment binding, while authenticated routes
use the request runtime environment. No new secret or schema is required.

New channel writes and new release/digest queue rows are encrypted. Old raw
destinations are still read at the authorized test/delivery boundary and
validated by the existing provider logic, provided the encryption key is
configured. A malformed envelope never falls back to raw delivery. No
credentials or destination are returned in the Cloudflare notification settings
API; the API exposes fixed error text instead of old provider exception strings.
The native scheduler still excludes email and Jira; only the authenticated
delivery route can send those providers.

## Deployment and rollback

Do not inspect, export, bulk rewrite or rotate existing destination credentials
as part of this change. Pre-existing plaintext channel and queue rows remain
unchanged; a separate authorized operator procedure is required for remediation
of historical storage and any credential rotation. No historical credential
exposure is inferred merely because a raw storage path existed.

Verify the same existing key is available to both request and scheduled Worker
environments before enabling outbound operations; do not log the key. Missing
keys fail closed rather than consuming queue attempts. A wrong key or damaged
authentication tag cannot be distinguished; the affected queue row is deferred
with fixed backoff and no delivery attempt consumed. Malformed envelope syntax
is a validation failure subject to bounded retry/dead-letter. Legacy raw targets
require configured encryption as well. Invalid channel envelope syntax defers
only the affected digest channel or badge release; other teams keep progressing.
Digest periods stay incomplete until invalid channels are repaired, while
successful channel rows remain deduplicated. Database/quota errors propagate.
Shared URL checks reject obvious local/private, credential-bearing and IPv6
literal targets and enforce exact Slack paths. No DNS resolution/rebinding
guarantee is implied; redirects remain disabled.

Once new encrypted rows have been written, do not roll back delivery readers
to a version that understands only raw targets. Keep the envelope reader and
key available in any rollback build. If that is impossible, pause outbound
processing and obtain a reviewed recovery plan rather than converting rows to
plaintext. This change does not alter deployment bindings, billing, data
retention or production configuration.

Tests use fake destinations and mocked network sends only.
