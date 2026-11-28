#!/usr/bin/env bash
# Uploads a Vite build to S3 with cache headers. Never deletes objects.
# Usage: S3_BUCKET=<bucket> bash scripts/deploy/upload-s3.sh [dist-dir]
set -euo pipefail

: "${S3_BUCKET:?S3_BUCKET is required}"
DIST="${1:-dist}"

[ -f "$DIST/index.html" ] || { echo "No build found in '$DIST'." >&2; exit 1; }
[ -d "$DIST/assets" ] || { echo "No '$DIST/assets' directory." >&2; exit 1; }

IMMUTABLE='public, max-age=31536000, immutable'
SHORT='public, max-age=3600'

# 1. Content-hashed files first, so a new index.html never references a missing file.
aws s3 cp "$DIST/assets" "s3://$S3_BUCKET/assets" --recursive \
  --cache-control "$IMMUTABLE" --only-show-errors

# 2. Files from public/ keep stable names, so they get a short lifetime.
aws s3 cp "$DIST" "s3://$S3_BUCKET/" --recursive \
  --exclude 'assets/*' --exclude 'index.html' --exclude '*.m4a' \
  --cache-control "$SHORT" --only-show-errors

# The CLI does not guess a browser-friendly type for .m4a.
aws s3 cp "$DIST" "s3://$S3_BUCKET/" --recursive \
  --exclude '*' --include '*.m4a' --exclude 'assets/*' \
  --content-type 'audio/mp4' --cache-control "$SHORT" --only-show-errors

# 3. The entry point goes last and is always revalidated.
aws s3 cp "$DIST/index.html" "s3://$S3_BUCKET/index.html" \
  --content-type 'text/html; charset=utf-8' --cache-control 'no-cache' --only-show-errors

echo "Upload complete."
