#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_BIN="/usr/lib/postgresql/17/bin"
PG_DATA="$ROOT_DIR/.pgdata/data"
PG_RUN="$ROOT_DIR/.pgdata/run"
PG_LOG="$ROOT_DIR/.pgdata/postgres.log"
PG_PORT="${LOCAL_PG_PORT:-55432}"

mkdir -p "$PG_RUN"

if [ ! -f "$PG_DATA/PG_VERSION" ]; then
  "$PG_BIN/initdb" -D "$PG_DATA" -U tableflow --auth=scram-sha-256 --pwfile=<(printf "tableflow\n") -E UTF8 --locale=C.UTF-8 >/dev/null
  printf "\nlisten_addresses = '127.0.0.1'\nport = %s\nunix_socket_directories = '%s'\n" "$PG_PORT" "$PG_RUN" >> "$PG_DATA/postgresql.conf"
fi

cleanup() {
  "$PG_BIN/pg_ctl" -D "$PG_DATA" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$PG_BIN/pg_ctl" -D "$PG_DATA" -l "$PG_LOG" -o "-k $PG_RUN -p $PG_PORT" start >/dev/null
for _ in $(seq 1 30); do
  if "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

export PGPASSWORD=tableflow
if ! "$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U tableflow -lqt | cut -d \| -f 1 | grep -qw tableflow; then
  "$PG_BIN/createdb" -h 127.0.0.1 -p "$PG_PORT" -U tableflow tableflow
fi

export DIRECT_DATABASE_URL="postgresql://tableflow:tableflow@127.0.0.1:${PG_PORT}/tableflow"
export DATABASE_URL="postgresql://tableflow_app:tableflow_app@127.0.0.1:${PG_PORT}/tableflow"

"$@"
