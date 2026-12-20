#!/usr/bin/env bash
# The two processes use their own Node versions and dependency trees.
set -euo pipefail
export ABSCISSA_TEST_SITE="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${1:?Pass the path to the trusted Agent checkout}"
test -f tests/worker-issuer.mjs && test -f scripts/check-worker.sh
test -f "$ABSCISSA_TEST_SITE/.next/BUILD_ID"
curl --silent --show-error --fail --max-time 20 http://127.0.0.1:8765/ -o /dev/null
spec=$(mktemp --suffix=.spec.mjs tests/abscissa-XXXXXXXX)
trap 'rm -f -- "$spec"' EXIT
cp "$ABSCISSA_TEST_SITE/scripts/agent/browser.mjs" "$spec"
export AGENT_TEST_NODE_ISSUER=1 AGENT_TEST_HTTPS=1
if [[ "${AGENT_TEST_VERCEL:-}" == 1 ]]; then
  test -f tests/vercel-ingress.mjs || { echo "Use an Agent checkout with Vercel issuer support" >&2; exit 1; }
  unset AGENT_TEST_RENDER
  node apps/issuer/build-vercel.mjs
else
  export AGENT_TEST_RENDER=1
fi
unset AGENT_MCP_HOST AGENT_WEBSITE_SDK AGENT_SECOND_RUNTIME
bash scripts/check-worker.sh "$spec"
