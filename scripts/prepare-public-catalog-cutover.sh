#!/usr/bin/env bash
set -euo pipefail

: "${CLOUDFLARE_ACCOUNT_ID:?Cloudflare account is required}"
: "${CLOUDFLARE_API_TOKEN:?Cloudflare API token is required}"

configuration=$(node <<'NODE'
const fs = require("node:fs");
const ts = require("typescript");
const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", fs.readFileSync("wrangler.jsonc", "utf8"));
if (parsed.error) throw new Error("Invalid Wrangler configuration");
process.stdout.write(JSON.stringify(parsed.config));
NODE
)
worker=$(jq -er '.name | select(test("^[a-z0-9-]+$"))' <<< "$configuration")
database_id() {
  jq -er --arg binding "$1" '[.d1_databases[] | select(.binding == $binding) | .database_id]
    | select(length == 1) | .[0] | select(test("^[a-f0-9-]{36}$"))' <<< "$configuration"
}
source_id=$(database_id ABSCISSA_LEGACY_SCAN_DATA)
target_id=$(database_id ABSCISSA_REGISTRY)
if [[ "$source_id" == "$target_id" ]]; then
  echo "::error::Catalog source and target must be separate databases."
  exit 1
fi

api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$worker"
cloudflare_read() {
  curl --fail --silent --show-error --max-time 30 \
    --header "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$api/$1"
}
version=$(cloudflare_read deployments | jq -er '
  select(.success == true) | .result.deployments[0].versions | select(length == 1)
  | .[0] | select(.percentage == 100) | .version_id | select(test("^[a-f0-9-]{36}$"))')
live_id=$(cloudflare_read "versions/$version" | jq -er '
  select(.success == true) | [.result.resources.bindings[]
    | select(.type == "d1" and .name == "ABSCISSA_REGISTRY") | (.database_id // .id)]
  | select(length == 1) | .[0] | select(test("^[a-f0-9-]{36}$"))')

if [[ "$live_id" == "$target_id" ]]; then
  echo "The production Worker already serves the isolated catalog."
  exit 0
fi
if [[ "${1:-}" == "--require-live-target" ]]; then
  echo "::error::The catalog has not switched. Run the standard Cloudflare deployment to verify and migrate it."
  exit 1
fi
if [[ "$live_id" != "$source_id" ]]; then
  echo "::error::The production Worker is serving an unexpected catalog database."
  exit 1
fi

staging=$(mktemp -d)
trap 'rm -r "$staging"' EXIT
export_catalog() {
  CLOUDFLARE_REGISTRY_DATABASE="$1" \
    node scripts/export-cloudflare-registry-snapshot.mjs --out "$2"
}
export_catalog ABSCISSA_LEGACY_SCAN_DATA "$staging/source.json"
export_catalog ABSCISSA_REGISTRY "$staging/target.json"
if ! cmp -s "$staging/source.json" "$staging/target.json"; then
  node scripts/import-public-registry-d1.mjs "$staging/source.json" \
    --split-dir "$staging/sql" --max-part-bytes 4000000
  for part in "$staging"/sql/part-*.sql; do
    npx wrangler d1 execute ABSCISSA_REGISTRY --remote --file "$part"
  done
  export_catalog ABSCISSA_REGISTRY "$staging/target.json"
fi
if ! cmp -s "$staging/source.json" "$staging/target.json"; then
  echo "::error::The isolated catalog differs from the live source after copying."
  exit 1
fi
echo "Verified complete catalog parity before production cutover."
echo "cutover=true" >> "$GITHUB_OUTPUT"
