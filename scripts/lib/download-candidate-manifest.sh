#!/usr/bin/env bash
set -euo pipefail

# No shell evaluation of workflow input. Pin the exact bytes, not merely a
# mutable run name or arbitrary remote URL.
if [[ ! "${CANDIDATE_MANIFEST_REF:-}" =~ ^([0-9]+):([0-9a-f]{64})$ ]]; then
  echo "candidate manifest reference must be RUN_ID:SHA256." >&2
  exit 1
fi
run_id="${BASH_REMATCH[1]}"
digest="${BASH_REMATCH[2]}"
directory=$(mktemp -d)
gh run download "$run_id" --repo "$GITHUB_REPOSITORY" --name guardrails-candidate-manifest --dir "$directory"
path="$directory/manifest.json"
if [[ ! -f "$path" || -L "$path" ]]; then
  echo "candidate manifest artifact is missing or invalid." >&2
  exit 1
fi
# The JS reader validates the schema and enforces a bounded text size as well.
if [[ "$(sha256sum "$path" | cut -d' ' -f1)" != "$digest" ]]; then
  echo "candidate manifest SHA-256 mismatch." >&2
  exit 1
fi
printf 'path=%s\nsha256=%s\n' "$path" "$digest" >> "$GITHUB_OUTPUT"
