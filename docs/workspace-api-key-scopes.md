# Workspace API key scopes

Workspace owners and admins can create machine credentials using
`POST /api/teams/{workspace_id}/api-keys` with a label and an optional `scopes`
array. For Cloudflare-backed workspaces, the allowed permissions are:

- `gate:read` — exact-release assessment through `POST /api/gate/bulk`.
- `collector:write` — capability inventory ingestion through
  `POST /api/collector/capabilities`, bound to the credential's workspace.

Example request body for a CI-only key:

```json
{"label":"CI gate","scopes":["gate:read"]}
```

The existing label-only UI/client request retains the Cloudflare default of
both explicitly stored permissions. New clients should request only the
permissions they need. An explicit empty, malformed or unknown scope set is
rejected; no key is issued. The legacy Supabase workspace provider only
supports `gate:read` (collector ingestion is not supported); a request for
collector access is rejected rather than silently issuing a different key.
List/create responses expose the effective scopes; raw key material is shown
only at issuance with a private, no-store response after confirmed storage.

At authentication, missing, empty, corrupted and unrecognized stored scopes
grant no permissions. A matching inactive, malformed expiry or invalid Cloudflare credential
cannot fall through to the compatibility provider; a configured storage
lookup/accounting failure returns unavailable rather than approval. No
existing credential rows or database schema are modified by this policy.
