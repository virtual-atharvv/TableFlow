#!/usr/bin/env bash
set -Eeuo pipefail

# TableFlow one-shot host verification kit (Steps C01-C16)
# Usage:
#   ./scripts/host-verify.sh [--list] [--clean] [--only C01,C02]
#   SOAK=1 ./scripts/host-verify.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="${HOST_VERIFY_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

# shellcheck source=scripts/lib/host_common.sh
source "${SCRIPT_DIR}/lib/host_common.sh"
# shellcheck source=scripts/lib/host_checks.sh
source "${SCRIPT_DIR}/lib/host_checks.sh"

usage() {
  cat <<'EOF'
TableFlow Host Verification Kit

Options:
  --list           List available checks (C01-C16) and exit 0.
  --only <ids>     Run specific check ID(s), comma-separated or repeatable (e.g. --only C01,C02).
  --clean          Tear down docker compose stacks/volumes before executing checks.
  -h, --help       Show this help text.

Environment variables:
  SOAK=1           Run 2-hour k6 dining ramp in C07 (default is ~10 min).
  HOST_RUN_DIR     Override output directory (default: docs/verification/host-run/<UTC-ts>).
EOF
}

CLEAN_FIRST=0
LIST_ONLY=0
declare -a ONLY_IDS=()

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --list)
      LIST_ONLY=1
      shift
      ;;
    --clean)
      CLEAN_FIRST=1
      shift
      ;;
    --only)
      if [[ "$#" -lt 2 ]]; then
        printf 'Missing value after --only\n' >&2
        exit 2
      fi
      IFS=',' read -r -a split_ids <<< "$2"
      ONLY_IDS+=("${split_ids[@]}")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if (( LIST_ONLY == 1 )); then
  for cid in "${HOST_ALL_CHECK_IDS[@]}"; do
    printf '%s\t%s\n' "${cid}" "$(host_check_title "${cid}")"
  done
  exit 0
fi

declare -a SELECTED_IDS=()
if [[ "${#ONLY_IDS[@]}" -gt 0 ]]; then
  for cid in "${ONLY_IDS[@]}"; do
    if ! host_check_title "${cid}" >/dev/null 2>&1; then
      printf 'Invalid check ID: %s\n' "${cid}" >&2
      exit 2
    fi
    SELECTED_IDS+=("${cid}")
  done
else
  SELECTED_IDS=("${HOST_ALL_CHECK_IDS[@]}")
fi

UTC_TS="$(date -u +%Y%m%dT%H%M%SZ)"
HOST_RUN_DIR="${HOST_RUN_DIR:-${ROOT_DIR}/docs/verification/host-run/${UTC_TS}}"
mkdir -p "${HOST_RUN_DIR}"
export HOST_RUN_DIR ROOT_DIR

RECORDS_TSV="$(mktemp "${HOST_RUN_DIR}/.records-XXXXXX.tsv")"
cleanup_main() {
  host_stop_bg_pids
  rm -f "${RECORDS_TSV}"
}
trap cleanup_main EXIT

host_preflight

if (( CLEAN_FIRST == 1 )); then
  host_log 'Running --clean teardown before checks...'
  if host_has_cmd docker && docker info >/dev/null 2>&1; then
    docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" down -v --remove-orphans >/dev/null 2>&1 || true
    docker compose -p tableflow-prod-smoke -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
fi

FAIL_COUNT=0

for cid in "${SELECTED_IDS[@]}"; do
  title="$(host_check_title "${cid}")"
  log_file="${HOST_RUN_DIR}/${cid}.log"
  start_s="$(date +%s)"

  host_log "START ${cid}: ${title}"
  if (
    set -Eeuo pipefail
    cd "${ROOT_DIR}"
    "check_${cid}"
  ) >"${log_file}" 2>&1; then
    rc=0
  else
    rc=$?
  fi

  end_s="$(date +%s)"
  dur_s=$((end_s - start_s))

  if (( rc == EXIT_CHECK_PASS )); then
    status="${STATUS_PASS}"
  elif (( rc == EXIT_CHECK_TOOL_MISSING )); then
    status="${STATUS_SKIPPED_TOOL_MISSING}"
  elif (( rc == EXIT_CHECK_NO_KEYS )); then
    status="${STATUS_SKIPPED_NO_KEYS}"
  else
    status="${STATUS_FAIL}"
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi

  host_log "DONE  ${cid}: ${status} (${dur_s}s) -> ${log_file}"
  printf '%s\t%s\t%s\t%d\t%s\n' "${cid}" "${title}" "${status}" "${dur_s}" "${log_file}" >>"${RECORDS_TSV}"
done

OS_INFO="$(host_detect_os)"
OS_PRETTY="${OS_INFO#*|}"
host_write_reports "${HOST_RUN_DIR}" "${RECORDS_TSV}" "${OS_PRETTY}" "${SOAK:-0}"

host_log "Summary written to ${HOST_RUN_DIR}/summary.md and ${HOST_RUN_DIR}/summary.json"
if (( FAIL_COUNT > 0 )); then
  host_warn "Host verification finished with ${FAIL_COUNT} FAIL result(s)."
  exit 1
fi
exit 0
