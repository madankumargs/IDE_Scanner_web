# Multi-extension scanning verification

## Four real Open VSX packages

One offline invocation of the scanner at `3debc8d` analyzed the four archives below. Their SHA-256 digests matched the Open VSX checksums. All four completed the enabled static checks. The policy allowed each version with the observations listed in the [scan evidence](../../artifacts/multi-scanning/local-static-scans.json).

| Extension | Version | Observations | Policy |
| --- | --- | ---: | --- |
| EditorConfig.EditorConfig | 0.18.2 | 4 | allow |
| oderwat.indent-rainbow | 8.4.0 | 2 | allow |
| usernamehw.errorlens | 3.30.0 | 4 | allow |
| formulahendry.auto-rename-tag | 0.1.10 | 7 | allow |

Native static analysis, JavaScript AST, module flow and bundled advisory checks ran. Semgrep, YARA and online dependency intelligence were unavailable. No extension code ran. The scanner read 23 files. A policy decision is limited to the checks performed and does not certify package safety.

The [Windows replay harness](../../artifacts/multi-scanning/replay.py) adapts child pipe polling and temporary inventory file sharing. Follow the paths and package URLs in the scan evidence to reproduce the local static stage. The raw report may contain machine paths and should stay local.

## Local API verification

The local test created a session and used the batch, claim, signed callback, detail and quota handlers with a SQLite adapter. The registry lookup, GitHub dispatch, Cloudflare bindings and rate limiters used local test doubles. The runner inputs came from the offline reports, signed individually with a test key.

- [Initial batch](../../artifacts/multi-scanning/api-initial.json) with two dispatched jobs and two waiting.
- [Completed batch](../../artifacts/multi-scanning/api-final.json) with four ready reports, one attempt each and no failed or incomplete items.
- [Stored package hashes and report IDs](../../artifacts/multi-scanning/api-hashes.json) and [one batch charged](../../artifacts/multi-scanning/api-quota.json).

The [repeatable lifecycle test](../../app/api/multi-scans/lifecycle.test.ts) separately uses synthetic scanner payloads to exercise one transient failure, one retry and a single daily charge.

## Browser verification

The [Playwright tests](../../tests/e2e/multi-scanning.spec.ts) use a fixture account and replay the recorded API responses. They check the selected versions, queue, automatic refresh, four report links and corresponding artifact hashes. The screenshots show the [workspace](../../artifacts/multi-scanning/04-dark-workspace-shell.png), [four selected releases](../../artifacts/multi-scanning/05-four-selected.png), [queue](../../artifacts/multi-scanning/06-two-active-two-queued.png) and [completed batch](../../artifacts/multi-scanning/07-four-local-reports.png).

The [guest gate](../../artifacts/multi-scanning/01-guest-sign-in-gate.png), [failure example](../../artifacts/multi-scanning/02-independent-results-and-retry.png) and [retry](../../artifacts/multi-scanning/03-single-item-retried.png) use synthetic fixtures. No live OAuth login, hosted job dispatch or production deployment was tested.

## Local playback

Run `node scripts/render-multi-scanning-launch.mjs` to export the announcement, then `node scripts/verify-multi-scanning-animation.mjs` to check it. Add `--verification` to each command for the walkthrough. Set `PLAYWRIGHT_CHROMIUM_PATH` to a browser with H.264 playback and `FFMPEG_PATH` to FFmpeg with libx264 if needed. Local MP4 exports are excluded from Git.
