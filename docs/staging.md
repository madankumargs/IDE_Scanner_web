# Test a release before production

The staging branch deploys the website and its existing admin dashboard together.
Test https://testui.abscissa.dev and https://testui.abscissa.dev/admin.
Use test accounts and synthetic data. The site displays STAGING and the admin
top bar displays Staging · Test data. The production addresses remain
https://abscissa.dev and https://admin.abscissa.dev.

## First deployment

1. Create empty D1 databases named `abscissa-registry-staging` and
   `abscissa-scan-data-staging`. Register a dedicated GitHub OAuth application
   with homepage https://testui.abscissa.dev and callback
   https://testui.abscissa.dev/api/auth/callback/github.
2. Add a GitHub environment called `staging` restricted to the staging branch.
   Set its variables and secrets below. Protect the production environment
   separately. Keep production credentials out of staging.
3. Create the inactive `abscissa-web-staging` Worker in Cloudflare and turn off
   its workers.dev and preview URLs. Attach `testui.abscissa.dev` to this Worker
   only. Apply the SQL files in filename order to their staging databases.
   Use `d1/migrations-registry` for the registry and `d1/migrations` for scan
   data. Record each applied filename in D1’s `d1_migrations` table. Before
   deploying future schema changes, check those two migration histories
   and apply only pending files with a database administrator account.
   Push the reviewed changes to staging. GitHub updates the existing Worker.
   It runs before assets, requires the approved GitHub user's staging session
   and returns a private sign-in page for signed-out requests. The two GitHub
   login routes and crawler exclusions remain available without a session.
   The GitHub callback checks the numeric account ID before saving a user.
   No Cloudflare Access subscription is required.
4. Check the GitHub login and admin dashboard with the approved user.
   The deployment check verifies the guest boundary and OAuth destination.
   It never signs in as the owner. Mail, scan dispatch, social publishing and
   the production cross-domain admin handoff are outside this test setup.
5. Require reviews for staging and main. Keep staging after promotion.

## GitHub staging environment

| Variable | Value |
| --- | --- |
| STAGING_CLOUDFLARE_ACCOUNT_ID | Account containing the test domain |
| STAGING_REGISTRY_ID | Test registry D1 ID |
| STAGING_SCAN_DATA_ID | Test app D1 ID |
| STAGING_ADMIN_USER_IDS | One approved account in the form `github:123456` |
| STAGING_GITHUB_CLIENT_ID | Test GitHub OAuth app client ID |

Set `STAGING_CLOUDFLARE_API_TOKEN` and `STAGING_GITHUB_CLIENT_SECRET` as
environment secrets. Use the Individual Workers Editor role on
`abscissa-web-staging` only. Keep domain administration and direct D1
access outside the workflow. Rotate expiring tokens before deployment.
The workflow passes the dedicated OAuth secret to the staging Worker on deploy.

## Release process

1. Start feature branches from staging. Merge reviewed work into staging.
2. Check the staging run. It tests the code, builds the Worker,
   deploys and checks the revision, site, registry, sign-in
   destination and indexing headers. A failed run stops promotion.
3. Check the homepage, search, reports and workspace on mobile and desktop.
   Sign in as a staging admin, open the dashboard, and verify the test label
   and an empty or seeded test dataset. Check a normal user cannot view it.
4. Open a staging-to-main PR. Keep the staging revision stable while reviewing.
   Both production workflows check the full file tree against the latest
   successful staging run before any deployment work. The check allows a
   different merge commit SHA when all tracked files match. If they differ,
   reconcile the changes on staging and test again before release.
5. Approve the production deployment and verify both production URLs.
   Roll back through a tested revert on staging. Check database compatibility
   separately because reverting code does not revert migrations.
