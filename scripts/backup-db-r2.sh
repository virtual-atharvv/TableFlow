#!/usr/bin/env bash
set -Eeuo pipefail

# Scheduled PostgreSQL logical backup to Cloudflare R2 (or compatible S3).
# Intended for Railway Cron / host cron / GitHub scheduled backup job.

DB_URL="${DATABASE_URL_DIRECT:-${DIRECT_DATABASE_URL:-${DATABASE_URL:-}}}"
if [[ -z "${DB_URL}" ]]; then
  echo "ERROR: DATABASE_URL_DIRECT (or DIRECT_DATABASE_URL / DATABASE_URL) is required." >&2
  exit 2
fi

PREFIX="${BACKUP_R2_PREFIX:-pg-backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

DUMP_FILE="${WORK_DIR}/tableflow-${STAMP}.dump.gz"
SHA_FILE="${DUMP_FILE}.sha256"

echo "==> Dumping PostgreSQL database (compressed custom format)..."
pg_dump --format=custom --no-owner --no-acl "${DB_URL}" | gzip -c > "${DUMP_FILE}"
sha256sum "${DUMP_FILE}" | awk '{print $1}' > "${SHA_FILE}"

echo "==> Uploading backup & checksum to R2 (${S3_BUCKET}/${PREFIX}/)..."
node "$(dirname "$0")/lib/r2-s3.mjs" put "${DUMP_FILE}" "${PREFIX}/tableflow-${STAMP}.dump.gz"
node "$(dirname "$0")/lib/r2-s3.mjs" put "${SHA_FILE}" "${PREFIX}/tableflow-${STAMP}.dump.gz.sha256"

echo "Backup complete: ${PREFIX}/tableflow-${STAMP}.dump.gz"
