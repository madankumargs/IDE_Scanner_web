# Continue with Agent on Abscissa

An agent can save public investigations for a later visit. Its reading list belongs to the verified issuer and subject on this site. This feature creates no team, user, billing, scan or admin permissions. Existing personal sign-in remains available. Agent sign-in requires a separate browser context with no personal session.

## Rehearse locally

Use trusted checkouts of this branch and [Continue with Agent](https://github.com/preethamak/Agent) at revision `c775073` or a reviewed compatible revision. Prepare the provider's PostgreSQL, Chromium, npm dependencies and console Worker per its local setup. Run `npm run build:pilot` in Agent first. The provider test needs Node 24 and its own disposable database. Use Node 22 for Abscissa.

In Abscissa, build the page with the pilot switch enabled and start it on loopback. Do not forward test ports publicly.

```sh
npm ci
NEXT_PUBLIC_AGENT_LOGIN=1 npm run build
npm run start
```

In another terminal with Node 24 active, from Abscissa, run the following with the absolute path of the trusted provider checkout.

```sh
AGENT_TEST_VERCEL=1 bash scripts/agent/check.sh /workspaces/Agent
```

The flag builds and loads the Vercel issuer function with disposable TLS, credentials and PostgreSQL in the test environment. Omit the flag to exercise the Render proxy. Neither path contacts a live deployment.

This Linux runner copies its Playwright spec into the provider's test directory under a unique temporary name and removes it on exit. It uses the provider's HTTPS test harness. Do not run another provider suite on those ports at the same time. The test uses a virtual operator passkey, a reserved DNS fixture, a real site key proof, an approved runtime installation and a signed authorization code exchange. Chromium resolves the reserved partner name only inside the isolated browser. The test serves the compiled Next.js frontend, runs the Worker handler in Node with Miniflare D1, restarts the website handler and uses a fresh browser context for the return. No live domain, customer records or service credentials are required.

## Hosted release gates

1. Select the permanent HTTPS issuer and the exact Abscissa site origin. Register the callback at `/auth/agent/callback`, verify the provider's DNS TXT challenge, and bind the site's own P-256 public key. Use the provider's site setup command on a trusted operator machine. Retain the site's matching private key in operator-controlled secret storage. Keep all issuer signing material separate.
2. The private staging Worker uses `abscissa-agent-staging` behind its GitHub gate. An agent browser cannot use that owner session. Provision a separate D1 database for each additional environment. Apply `d1/migrations-agent/0001_agent_access.sql` once and bind it as `ABSCISSA_AGENT_DATA`. Keep registry, user and team databases separate. Never share the same D1 database across environments.
3. On the Worker, set `AGENT_SITE_ORIGIN`, `AGENT_ISSUER` (both bare HTTPS origins) and `AGENT_CLIENT_ID`. Set the secret binding `AGENT_PKCS8` to the base64-encoded DER PKCS#8 website key from step 1. Do not paste keys into documentation, chat, browser forms or build output. Build Next.js with `NEXT_PUBLIC_AGENT_LOGIN=1` and set the runtime variable `AGENT_ENABLED=1` only for the approved release. Both switches default off.
4. Keep the private staging GitHub gate intact. A clean autonomous browser cannot use that deployment. Use an approved isolated pilot hostname for the first hosted test, with a fresh registration, an isolated database and no privileged data. Do not reuse an operator's browser or cookies. Confirm the issuer and console are reachable, then register and approve a test agent. Repeat both visits including saving, sign-out, a fresh browser, removal, and blocking a new visit after disabling registration.
5. Use the normal reviewed staging and production workflows after collecting hosted evidence. Disable the feature by removing `AGENT_ENABLED` and rebuilding without the public switch. End outstanding site sessions at the site before re-enabling. A provider revocation blocks new sign-ins, while an existing site session lasts until logout or its 30-minute expiry.
