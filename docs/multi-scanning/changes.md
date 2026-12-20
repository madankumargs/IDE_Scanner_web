# Multi-extension scanning

Open **Workspace → Multi-extension scanning** in the left sidebar. Choose up to five releases from registry search or paste extension IDs, then select **Start batch**. The workspace updates active batches automatically. Open individual reports as they finish or retry a failed item when eligible.

## Implementation

- Account sessions scope batch history, selection and daily usage. Submission is idempotent and a retry keeps the original batch charge.
- D1 migration `0021_multi_scan_batches.sql` adds batch storage and admission tracking. The worker coordinates dispatch, signed callbacks, recovery and independent item states.
- The workspace uses dark navigation, search and results panels with a responsive layout. Links return to the selected workspace section.
- Deployment requires the D1 migration, the multi-scan flag, the corresponding scanner workflow and configured authentication, dispatch and callback secrets.

## Verification

- 1,285 Vitest tests passed in 260 files using Node 22. The Windows shell tests require Git Bash and jq.
- Four Playwright tests passed in Chrome, including a replay of the local batch and a separate retry scenario.
- TypeScript passed. ESLint reported seven existing warnings and no errors.
- Earlier mutation checks detected all four injected regressions in allowance enforcement, duplicate callbacks, admission and retry charging.

See [verification evidence](evidence.md) for the four offline scans, backend checks, browser captures and unverified hosted services.
