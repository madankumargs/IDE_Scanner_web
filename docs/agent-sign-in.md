# Continue with Agent on Abscissa

An agent signs in at /account alongside the existing providers. The standard /workspace route loads the agent’s own saved investigations when no personal session exists. Only public research is available. This grants no team, scan, billing or admin permissions. Use a dedicated browser context.

## Rehearse locally

Use trusted checkouts of this branch and [Continue with Agent](https://github.com/preethamak/Agent) at a reviewed revision supporting account-page sign-in. Prepare the provider's PostgreSQL, Chromium, npm dependencies and console Worker per its local setup. Run `npm run build:pilot` in Agent first. The provider test needs Node 24 and its own disposable database. Use Node 22 for Abscissa.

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
3. On the Worker, set `AGENT_SITE_ORIGIN`, `AGENT_ISSUER` (both bare HTTPS origins) and `AGENT_CLIENT_ID`. Set the secret binding `AGENT_PKCS8` to the base64-encoded DER PKCS#8 website key from step 1. Do not paste keys into documentation, chat, browser forms or build output. Build Next.js with `NEXT_PUBLIC_AGENT_LOGIN=1` and set the runtime variable `AGENT_ENABLED=1` only for the approved release. The Cloudflare build includes the button. Its visibility requires a successful runtime readiness check.
4. Keep the private staging GitHub gate intact. A clean autonomous browser cannot use that deployment. Use an approved isolated pilot hostname for the first hosted test, with a fresh registration, an isolated database and no privileged data. Do not reuse an operator's browser or cookies. Confirm the issuer and console are reachable, then register and approve a test agent. Repeat both visits including saving, sign-out, a fresh browser, removal, and blocking a new visit after disabling registration.
5. Use the normal reviewed staging and production workflows after collecting hosted evidence. Disable the feature by removing `AGENT_ENABLED` and rebuilding without the public switch. End outstanding site sessions at the site before re-enabling. A provider revocation blocks new sign-ins, while an existing site session lasts until logout or its 30-minute expiry.


## Temporary issuer beta

Only the exact registered client IDs for the isolated pilot and abscissa.dev may opt in to https://agent-issuer.vercel.app. The client, site origin, issuer and AGENT_DISPOSABLE_PILOT switch must match. Each site has its own D1 and website key. The production Worker uses abscissa-agent-production. Apply the agent migrations to ABSCISSA_AGENT_DATA before a release that changes its schema. Keep AGENT_PKCS8 in the Worker secret store.

Build with npm run cf:build. Deploy the isolated rehearsal with wrangler deploy --config wrangler.agent-beta.json --keep-vars after excluding the internal registry mirror from assets. Use a separate approved QA runtime for each hostname. Verify both new and returning logins, workspace changes, absence of a personal session and logout. The testui GitHub gate must remain private.

To stop beta sign-in set AGENT_ENABLED to 0 and redeploy. Invalidate outstanding agent sessions before re-enabling. Beta identities and saved items do not automatically transfer to a different issuer. Do not merge accounts by email or display name.

## Site session maintenance

On the agent Worker, AGENT_ACCESS=view makes existing sessions read-only. Omit the setting for normal saving. AGENT_TRAFFIC=draining hides the provider and stops new sign-ins while pending callbacks, workspace access and logout continue. An unknown mode disables agent routing.

To pause, set AGENT_TRAFFIC=paused and deploy. Before reopening, wait for the old Worker to stop serving traffic and set AGENT_GENERATION to a fresh, increasing positive decimal value (up to 12 digits). Keep it on every later deployment including rollback. Resume with AGENT_TRAFFIC=open. Changing the generation invalidates previous sessions and callbacks without deleting saved items. Never restore a previous generation. Pausing alone does not erase D1 rows.

From the repository root, generate a statement with `node scripts/agent/sessions.mjs pilot status` or `node scripts/agent/sessions.mjs pilot list`. Review it and run it in the matching dedicated D1 console. To revoke one session, use `node scripts/agent/sessions.mjs pilot end REF ACCOUNT EXPIRES` with the three exact values from list. Verify one returned row and repeat status. For production substitute production for pilot. Counts include unexpired rows from all generations. Pending counts exclude exchanges already in flight. No public administrative route is added.

Run `node --test scripts/agent/sessions.check.mjs` on Node 22. The fixture uses the existing SQLite schema. No database migration is required.
