#!/usr/bin/env bash
set -euo pipefail

# TableFlow Backup & Restore Drill (§14 durability · §18 P11 exit proof)
# Dumps source database, restores into clean scratch DB, verifies row counts + RLS policies,
# reports RTO timing, and cleans up scratch DB.

if [[ -z "${PG_BIN:-}" ]]; then
  if command -v pg_dump >/dev/null 2>&1; then
    PG_BIN="$(dirname "$(command -v pg_dump)")"
  else
    PG_BIN="/usr/lib/postgresql/17/bin"
  fi
fi
DIRECT_URL="${DIRECT_DATABASE_URL:-postgresql://tableflow:tableflow@127.0.0.1:55432/tableflow}"
DRILL_DB="tableflow_restore_drill"
DUMP_FILE="$(mktemp /tmp/tableflow-backup-XXXXXX.sql)"

cleanup() {
  rm -f "$DUMP_FILE"
  PGPASSWORD=tableflow "$PG_BIN/psql" "$DIRECT_URL" -c "DROP DATABASE IF EXISTS $DRILL_DB;" >/dev/null 2>&1 || true
}
trap cleanup EXIT

START_MS=$(date +%s%3N)

echo "[1/4] Dumping primary database via pg_dump..."
"$PG_BIN/pg_dump" "$DIRECT_URL" --no-owner --no-privileges -f "$DUMP_FILE"
DUMP_BYTES=$(wc -c < "$DUMP_FILE")

echo "[2/4] Creating scratch restore database '$DRILL_DB'..."
"$PG_BIN/psql" "$DIRECT_URL" -c "DROP DATABASE IF EXISTS $DRILL_DB;" >/dev/null
"$PG_BIN/psql" "$DIRECT_URL" -c "CREATE DATABASE $DRILL_DB;" >/dev/null

DRILL_URL="${DIRECT_URL%/*}/$DRILL_DB"

echo "[3/4] Restoring dump into '$DRILL_DB'..."
"$PG_BIN/psql" "$DRILL_URL" -v ON_ERROR_STOP=1 -f "$DUMP_FILE" >/dev/null

echo "[4/4] Verifying integrity (table counts, RLS policies, append-only triggers)..."
VERIFICATION=$(
  "$PG_BIN/psql" "$DRILL_URL" -t -A -c "
    SELECT json_build_object(
      'tenants', (SELECT COUNT(*) FROM tenants),
      'venues', (SELECT COUNT(*) FROM venues),
      'tables', (SELECT COUNT(*) FROM tables),
      'menu_items', (SELECT COUNT(*) FROM menu_items),
      'deals', (SELECT COUNT(*) FROM deals),
      'rls_policies', (SELECT COUNT(*) FROM pg_policies WHERE schemaname = 'public'),
      'append_only_triggers', (SELECT COUNT(*) FROM pg_trigger WHERE tgname LIKE '%append_only%')
    )::text;
  "
)

END_MS=$(date +%s%3N)
ELAPSED_MS=$((END_MS - START_MS))

echo "Backup size: ${DUMP_BYTES} bytes"
echo "Restore verification: ${VERIFICATION}"
echo "Restore drill RTO elapsed: ${ELAPSED_MS} ms (target RTO <= 3600000 ms)"
