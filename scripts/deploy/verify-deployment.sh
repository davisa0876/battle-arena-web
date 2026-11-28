#!/usr/bin/env bash
# Checks that a public URL serves exactly this build, including SPA routes.
# Usage: bash scripts/deploy/verify-deployment.sh <dist-dir> <base-url>
# Optional: VERIFY_ATTEMPTS (default 20), VERIFY_DELAY seconds (default 15).
set -euo pipefail

DIST="${1:?dist directory is required}"
BASE="${2:?base URL is required}"
BASE="${BASE%/}"
ATTEMPTS="${VERIFY_ATTEMPTS:-20}"
DELAY="${VERIFY_DELAY:-15}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILURES=0

# fetch <path>: body in $TMP/body, headers in $TMP/headers, prints the status code.
fetch() {
  rm -f "$TMP/body" "$TMP/headers"
  curl -sS --max-time 30 -D "$TMP/headers" -o "$TMP/body" -w '%{http_code}' "$BASE$1" || echo 000
}

header() {
  { grep -i "^$1:" "$TMP/headers" || true; } | tail -n 1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'
}

fail() {
  echo "FAIL $1"
  FAILURES=$((FAILURES + 1))
}

# The invalidation takes a moment: wait until the new index.html is served.
for attempt in $(seq 1 "$ATTEMPTS"); do
  status="$(fetch /)"
  if [ "$status" = 200 ] && cmp -s "$TMP/body" "$DIST/index.html"; then
    break
  fi
  if [ "$attempt" = "$ATTEMPTS" ]; then
    echo "FAIL $BASE/ did not serve the new index.html (last status: $status)."
    exit 1
  fi
  echo "Waiting for the new index.html (attempt $attempt/$ATTEMPTS, status $status)..."
  sleep "$DELAY"
done
echo "OK   / serves the new index.html"

case "$(header cache-control)" in
  *no-cache*) echo "OK   index.html is revalidated" ;;
  *) fail "index.html Cache-Control is '$(header cache-control)', expected no-cache" ;;
esac

# Every built file must be served byte for byte. A missing object would come back
# as index.html with status 200 (SPA error mapping), which the comparison catches.
count=0
while IFS= read -r file; do
  path="/${file#"$DIST"/}"
  status="$(fetch "$path")"
  if [ "$status" != 200 ] || ! cmp -s "$TMP/body" "$file"; then
    fail "$path (status $status, content differs or is missing)"
    continue
  fi
  type="$(header content-type)"
  case "$path" in
    *.js) [[ "$type" == *javascript* ]] || fail "$path Content-Type is '$type'" ;;
    *.css) [[ "$type" == text/css* ]] || fail "$path Content-Type is '$type'" ;;
    *.svg) [[ "$type" == image/svg+xml* ]] || fail "$path Content-Type is '$type'" ;;
    *.m4a) [[ "$type" == audio/* ]] || fail "$path Content-Type is '$type'" ;;
  esac
  case "$path" in
    /assets/*) [[ "$(header cache-control)" == *immutable* ]] || fail "$path is not marked immutable" ;;
  esac
  count=$((count + 1))
done < <(find "$DIST" -type f ! -path "$DIST/index.html" | sort)
echo "OK   $count static files match the build"

for route in /creatures /login /pvp /creatures/example; do
  status="$(fetch "$route")"
  if [ "$status" = 200 ] && cmp -s "$TMP/body" "$DIST/index.html"; then
    echo "OK   SPA route $route"
  else
    fail "SPA route $route (status $status)"
  fi
done

if [ "$FAILURES" -gt 0 ]; then
  echo "$FAILURES check(s) failed."
  exit 1
fi
echo "Deployment verified: $BASE"
