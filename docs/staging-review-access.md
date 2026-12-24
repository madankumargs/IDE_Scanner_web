# Private staging reviewer access

The staging Worker remains private on `https://testui.abscissa.dev`. The existing
single numeric GitHub ID in `STAGING_ADMIN_USER_IDS` stays the only configured
app administrator. It is not a reviewer roster.

An authorized operator may separately configure the staging environment's
`STAGING_REVIEWER_GITHUB_IDS` variable to the explicitly approved reviewers'
stable numeric GitHub account IDs, comma-separated (maximum 20 reviewers).
Use official GitHub numeric IDs, never usernames or email addresses. No value
means only the existing staging administrator is permitted. Emptying the
reviewer list revokes all reviewer access without changing the administrator.
The change takes effect after the ordinary reviewed staging deployment;
already-issued sessions are checked against the current allowlist per request.
Malformed configuration is rejected before deployment and denied at runtime.

This does not grant app administration, change production auth, or open access
to the public. GitHub callback identity is checked before the staging-only
exact-subject account upsert; conflicting email/account rows do not issue a
session for another identity. The normal GitHub OAuth state/cookie flow,
private/no-store/noindex response headers and staging D1 separation remain.

If GitHub sign-in fails, the retry page distinguishes an unapproved account
from expired/incomplete sign-in without disclosing account IDs, tokens or
configuration. Ask the reporter only for the final `error` category or their
public GitHub username; never ask for callback URLs, code/state, credentials,
or cookies.
