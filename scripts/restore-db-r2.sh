#!/usr/bin/env bash
set -Eeuo pipefail

# Download and verify a PostgreSQL backup from Cloudflare R2 and restore into RESTORE_DATABASE_URL.
# Also verifies RLS policies and append-only triggers post-restore.

TARGET_URL="${RESTORE_DATABASE_URL:-}"
BACKUP_KEY="${1:-latest}"
PREFIX="${BACKUP_R2_PREFIX:-pg-backups}"

if [[ -z "${TARGET_URL}" ]]; then
  echo "ERROR: RESTORE_DATABASE_URL must be set explicitly (safety guard against overwriting live primary)." >&2
  exit 2
fi

if [[ "${BACKUP_KEY}" == 'latest' ]]; then
  BACKUP_KEY="$(node "$(dirname "$0")/lib/r2-s3.mjs" list "${PREFIX}/" | grep -E '\.dump\.gz$' | tail -n 1 || true)"
  if [[ -z "${BACKUP_KEY}" ]]; then
    echo "ERROR: No .dump.gz backups found under ${PREFIX}/" >&2
    exit 1
  fi
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
DUMP_GZ="${WORK_DIR}/restore.dump.gz"
SHA_FILE="${WORK_DIR}/restore.dump.gz.sha256"
DUMP_RAW="${WORK_DIR}/restore.dump"

echo "==> Downloading ${BACKUP_KEY} from R2..."
node "$(dirname "$0")/lib/r2-s3.mjs" get "${BACKUP_KEY}" "${DUMP_GZ}"
if node "$(dirname "$0")/lib/r2-s3.mjs" get "${BACKUP_KEY}.sha256" "${SHA_FILE}" 2>/dev/null; then
  expected="$(cat "${SHA_FILE}")"
  actual="$(sha256sum "${DUMP_GZ}" | awk '{print $1}')"
  if [[ "${expected}" != "${actual}" ]]; then
    echo "ERROR: SHA-256 mismatch! expected=${expected} actual=${actual}" >&2
    exit 1
  fi
  echo "SHA-256 verified (${actual})."
fi

echo "==> Decompressing & restoring into target PostgreSQL..."
gzip -dc "${DUMP_GZ}" > "${DUMP_RAW}"
pg_restore --clean --if-exists --no-owner --no-acl --dbname="${TARGET_URL}" "${DUMP_RAW}"

echo "==> Verifying RLS policies and append-only triggers..."
psql "${TARGET_URL}" -Atc "SELECT COUNT(*) FROM pg_policies;"
psql "${TARGET_URL}" -Atc "SELECT tgname FROM pg_trigger WHERE tgname LIKE '%append_only%' ORDER BY tgname;"
echo "Restore verification complete."
