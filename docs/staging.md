# Test a release before production

The staging branch deploys the website and its existing admin dashboard together.
Test https://testui.abscissa.dev and https://testui.abscissa.dev/admin.
Use test accounts and synthetic data. The site displays STAGING and the admin
top bar displays Staging · Test data. The production addresses remain
https://abscissa.dev and https://admin.abscissa.dev.

## First deployment

1. In the Cloudflare account that owns abscissa.dev, protect the entire
   testui.abscissa.dev hostname with Access **before** attaching a domain.
   Allow your reviewers and a service token for the deployment check.
   The Worker custom domain supplies the hostname. Do not point it at production.
2. Create empty D1 databases named `abscissa-registry-staging` and
   `abscissa-scan-data-staging`. Use the IDs of these two databases only.
   Register a separate GitHub OAuth application with callback
   https://testui.abscissa.dev/api/auth/callback/github.
3. Add a GitHub environment called `staging` restricted to the staging branch.
   Set its variables and secrets below. Restrict the `production` environment to
   main, require a release reviewer and move production deployment credentials
   into that environment. Account for any separate production jobs still
   using repository secrets before removing them.
4. Push this change to staging first. Once the test Worker exists, set
   `GITHUB_OAUTH_CLIENT_SECRET` on **abscissa-web-staging** in Cloudflare using
   the test OAuth app. Rerun staging and test sign-in. No production data,
   mailer, cron jobs, production service binding or Supabase project is configured.
   Mail delivery, scan dispatch, social publishing and the separate production
   admin-domain SSO round trip are outside this test setup.
5. Require PRs and CI for staging and main. Keep staging as a long-lived
   branch. Before merging the first production PR, verify a successful staging
   run and review the test dashboard. Do not delete staging after promotion.

## GitHub staging environment

| Variable | Value |
| --- | --- |
| STAGING_CLOUDFLARE_ACCOUNT_ID | Account containing the test domain |
| STAGING_REGISTRY_ID | Test registry D1 ID |
| STAGING_SCAN_DATA_ID | Test app D1 ID |
| STAGING_ADMIN_USER_IDS | Comma-separated test admin IDs in the existing application format |
| STAGING_GITHUB_CLIENT_ID | Test GitHub OAuth app client ID |
| STAGING_ACCESS_READY | Set to true only after Access is configured |

Use separate environment secrets `STAGING_CLOUDFLARE_API_TOKEN`,
`STAGING_ACCESS_CLIENT_ID` and `STAGING_ACCESS_CLIENT_SECRET`. Never paste
their values in a PR. Keep production and staging deployment rights separate.

## Release process

1. Start feature branches from staging. Merge reviewed work into staging.
2. Check the staging run. It tests the code, builds the Worker, migrates the
   staging databases, deploys and checks the revision, site, registry, admin
   redirect and indexing headers. A failed run stops promotion.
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
