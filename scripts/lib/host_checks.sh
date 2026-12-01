#!/usr/bin/env bash
# Check implementations C01-C16 for scripts/host-verify.sh

if [[ -n "${HOST_CHECKS_SH_LOADED:-}" ]]; then
  return 0
fi
readonly HOST_CHECKS_SH_LOADED=1

readonly -a HOST_ALL_CHECK_IDS=(
  C01 C02 C03 C04 C05 C06 C07 C08
  C09 C10 C11 C12 C13 C14 C15 C16
)

host_check_title() {
  case "$1" in
    C01) printf 'Docker Compose up from zero on pinned images + health wait' ;;
    C02) printf 'Database migrate from zero + seed on compose Postgres' ;;
    C03) printf 'Build, typecheck, lint, test, coverage, and DB integration (ALLOW_DEGRADED_REDIS=false)' ;;
    C04) printf 'Two API instances + Socket.IO Redis adapter cross-instance delivery' ;;
    C05) printf 'Playwright E2E across chromium, webkit, and firefox' ;;
    C06) printf 'Lighthouse mobile Simulated Slow 4G audit (LCP<=2.0s, CLS<=0.05, TBT<=300ms)' ;;
    C07) printf 'k6 smoke + write-path ramp (10m default, 2h with SOAK=1) with live K6_QR_SIG' ;;
    C08) printf 'Gitleaks secret scan over full git history' ;;
    C09) printf 'pnpm audit --prod (fail on high/critical)' ;;
    C10) printf 'Semgrep scan (auto, p/owasp-top-ten, p/typescript)' ;;
    C11) printf 'Trivy filesystem + built Dockerfile image vulnerability scans' ;;
    C12) printf 'OWASP ZAP baseline scan on Guest + API' ;;
    C13) printf 'HTTP security header & cookie flag assertions across Guest, Console, API' ;;
    C14) printf 'Payments sandbox verification (Stripe + Razorpay live test-mode)' ;;
    C15) printf 'Backup & restore drill on compose Postgres (pg_dump + fresh scratch DB)' ;;
    C16) printf 'Production compose config validation + boot check with placeholder env' ;;
    *) return 1 ;;
  esac
}

host_port_listening() {
  local host="$1"
  local port="$2"
  node - "${host}" "${port}" <<'EOF'
const net = require('node:net');
const [host, portStr] = process.argv.slice(2);
const sock = net.createConnection({ host, port: Number(portStr) });
sock.once('connect', () => {
  sock.destroy();
  process.exit(0);
});
sock.once('error', () => {
  sock.destroy();
  process.exit(1);
});
setTimeout(() => process.exit(1), 500);
EOF
}

host_resolve_compose_ports() {
  if [[ -n "${HOST_RUN_DIR:-}" && -f "${HOST_RUN_DIR}/.compose-ports.env" ]]; then
    # shellcheck disable=SC1091
    source "${HOST_RUN_DIR}/.compose-ports.env"
  fi
  if [[ -z "${HOST_POSTGRES_PORT:-}" ]] && host_has_cmd docker && docker info >/dev/null 2>&1; then
    local mapped_pg
    mapped_pg="$(docker port tableflow-postgres 5432/tcp 2>/dev/null | head -n1 | sed -E 's/.*:([0-9]+)$/\1/' || true)"
    if [[ "${mapped_pg}" =~ ^[0-9]+$ ]]; then
      export HOST_POSTGRES_PORT="${mapped_pg}"
    fi
  fi
  if [[ -z "${HOST_REDIS_PORT:-}" ]] && host_has_cmd docker && docker info >/dev/null 2>&1; then
    local mapped_rd
    mapped_rd="$(docker port tableflow-redis 6379/tcp 2>/dev/null | head -n1 | sed -E 's/.*:([0-9]+)$/\1/' || true)"
    if [[ "${mapped_rd}" =~ ^[0-9]+$ ]]; then
      export HOST_REDIS_PORT="${mapped_rd}"
    fi
  fi
}

host_export_compose_env() {
  host_resolve_compose_ports
  local pg_port="${HOST_POSTGRES_PORT:-5432}"
  local rd_port="${HOST_REDIS_PORT:-6379}"
  export NODE_ENV='test'
  export LOG_LEVEL="${LOG_LEVEL:-warn}"
  export DATABASE_URL="${HOST_DATABASE_URL:-postgresql://tableflow_app:tableflow_app@127.0.0.1:${pg_port}/tableflow}"
  export DIRECT_DATABASE_URL="${HOST_DIRECT_DATABASE_URL:-postgresql://tableflow:tableflow@127.0.0.1:${pg_port}/tableflow}"
  export DATABASE_URL_DIRECT="${DATABASE_URL_DIRECT:-${DIRECT_DATABASE_URL}}"
  export REDIS_URL="${HOST_REDIS_URL:-redis://127.0.0.1:${rd_port}}"
  export ALLOW_DEGRADED_REDIS='false'
  export API_HOST="${API_HOST:-127.0.0.1}"
  export API_PORT="${API_PORT:-4000}"
  export API_PUBLIC_URL="${API_PUBLIC_URL:-http://127.0.0.1:4000}"
  export GUEST_PUBLIC_URL="${GUEST_PUBLIC_URL:-http://127.0.0.1:3000}"
  export CONSOLE_PUBLIC_URL="${CONSOLE_PUBLIC_URL:-http://127.0.0.1:5173}"
  export NEXT_PUBLIC_API_URL="${NEXT_PUBLIC_API_URL:-http://127.0.0.1:4000}"
  export VITE_API_URL="${VITE_API_URL:-http://127.0.0.1:4000}"
  export PAYMENT_PROVIDER_DEFAULT="${PAYMENT_PROVIDER_DEFAULT:-mock}"
  export EMAIL_PROVIDER="${EMAIL_PROVIDER:-mailpit}"
  export EMAIL_FROM="${EMAIL_FROM:-TableFlow <no-reply@example.com>}"
  export SMTP_HOST="${SMTP_HOST:-127.0.0.1}"
  export SMTP_PORT="${SMTP_PORT:-1025}"
  export JWT_ACCESS_SECRET="${JWT_ACCESS_SECRET:-host-verify-access-secret-minimum-32-chars-01}"
  export JWT_REFRESH_SECRET="${JWT_REFRESH_SECRET:-host-verify-refresh-secret-minimum-32-chars-02}"
  export GUEST_SESSION_SECRET="${GUEST_SESSION_SECRET:-host-verify-guest-secret-minimum-32-chars-03}"
  export QR_KEY_ENCRYPTION_KEY="${QR_KEY_ENCRYPTION_KEY:-MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=}"
  export DATA_ENCRYPTION_KEY="${DATA_ENCRYPTION_KEY:-MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=}"
}

host_wait_http_ok() {
  local url="$1"
  local timeout_s="${2:-30}"
  local elapsed=0
  while (( elapsed < timeout_s )); do
    if curl -fsS "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  host_warn "Timed out waiting for HTTP 200 at ${url}"
  return 1
}

host_wait_port_tcp() {
  local host="$1"
  local port="$2"
  local timeout_s="${3:-30}"
  node - "${host}" "${port}" "${timeout_s}" <<'EOF'
const net = require('node:net');
const [host, portStr, timeoutStr] = process.argv.slice(2);
const port = Number(portStr);
const deadline = Date.now() + Number(timeoutStr) * 1000;

function tryConnect() {
  const sock = net.createConnection({ host, port });
  sock.once('connect', () => {
    sock.destroy();
    process.exit(0);
  });
  sock.once('error', () => {
    sock.destroy();
    if (Date.now() >= deadline) {
      process.exit(1);
    }
    setTimeout(tryConnect, 500);
  });
}
tryConnect();
EOF
}

host_fetch_t01_qr_sig() {
  local api_url="$1"
  node - "${api_url}" <<'EOF'
const apiUrl = process.argv[2];
async function main() {
  const login = await fetch(`${apiUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' }),
  });
  if (!login.ok) throw new Error(`Login failed: ${login.status}`);
  const { accessToken } = await login.json();
  const headers = { authorization: `Bearer ${accessToken}` };

  const floors = await fetch(`${apiUrl}/v1/admin/floors`, { headers });
  if (!floors.ok) throw new Error(`Floors failed: ${floors.status}`);
  const floorsJson = await floors.json();
  const allTables = [
    ...(floorsJson.tables ?? []),
    ...((floorsJson.floors ?? []).flatMap((f) => f.tables ?? [])),
  ];
  const t01Id = allTables.find((t) => t.code === 'T01')?.id ?? null;
  if (!t01Id) throw new Error('T01 table not found in seeded venue');

  const rot = await fetch(`${apiUrl}/v1/admin/tables/${t01Id}/qr/rotate`, {
    method: 'POST',
    headers,
  });
  if (!rot.ok) throw new Error(`QR rotate failed: ${rot.status}`);
  const rotJson = await rot.json();
  const sig = new URL(rotJson.qrUrl).searchParams.get('k');
  if (!sig) throw new Error(`Missing ?k= in qrUrl: ${rotJson.qrUrl}`);
  process.stdout.write(sig);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
EOF
}

host_start_app_stack() {
  local root_dir="$1"
  local run_dir="$2"
  host_export_compose_env

  node "${root_dir}/apps/api/dist/server.js" >"${run_dir}/stack-api.log" 2>&1 &
  host_register_bg_pid "$!"
  host_wait_http_ok 'http://127.0.0.1:4000/readyz' 30

  (
    cd "${root_dir}/apps/guest"
    exec ./node_modules/.bin/next start -p 3000 -H 127.0.0.1
  ) >"${run_dir}/stack-guest.log" 2>&1 &
  host_register_bg_pid "$!"
  host_wait_http_ok 'http://127.0.0.1:3000' 30

  (
    cd "${root_dir}/apps/console"
    exec ./node_modules/.bin/vite preview --port 5173 --strictPort --host 127.0.0.1
  ) >"${run_dir}/stack-console.log" 2>&1 &
  host_register_bg_pid "$!"
  host_wait_http_ok 'http://127.0.0.1:5173' 30
}

check_C01() {
  if ! host_has_cmd docker || ! docker compose version >/dev/null 2>&1; then
    return "${EXIT_CHECK_TOOL_MISSING}"
  fi
  docker info >/dev/null 2>&1 || return 1

  host_log 'Tearing down any prior compose stack and volumes before zero-state boot...'
  docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" down -v --remove-orphans

  if [[ -z "${HOST_POSTGRES_PORT:-}" ]]; then
    if host_port_listening 127.0.0.1 5432; then
      HOST_POSTGRES_PORT='55432'
      host_log 'Port 5432 already in use on host; binding compose postgres to 127.0.0.1:55432.'
    else
      HOST_POSTGRES_PORT='5432'
    fi
  fi
  if [[ -z "${HOST_REDIS_PORT:-}" ]]; then
    if host_port_listening 127.0.0.1 6379; then
      HOST_REDIS_PORT='56379'
      host_log 'Port 6379 already in use on host; binding compose redis to 127.0.0.1:56379.'
    else
      HOST_REDIS_PORT='6379'
    fi
  fi
  export HOST_POSTGRES_PORT HOST_REDIS_PORT
  if [[ -n "${HOST_RUN_DIR:-}" ]]; then
    printf 'HOST_POSTGRES_PORT=%q\nHOST_REDIS_PORT=%q\n' "${HOST_POSTGRES_PORT}" "${HOST_REDIS_PORT}" > "${HOST_RUN_DIR}/.compose-ports.env"
  fi

  docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" up -d

  local attempt=0
  while (( attempt < 30 )); do
    local pg_ok=0
    local rd_ok=0
    if docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" exec -T postgres pg_isready -U tableflow -d tableflow >/dev/null 2>&1; then
      pg_ok=1
    fi
    if docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" exec -T redis redis-cli ping >/dev/null 2>&1; then
      rd_ok=1
    fi
    if (( pg_ok == 1 && rd_ok == 1 )); then
      break
    fi
    sleep 2
    attempt=$((attempt + 1))
  done

  if (( attempt >= 30 )); then
    host_warn 'Postgres or Redis did not pass healthcheck within 60s.'
    return 1
  fi

  if host_has_cmd curl; then
    host_wait_http_ok "${HOST_MINIO_HEALTH_URL:-http://127.0.0.1:9000/minio/health/live}" 20
  fi
  host_wait_port_tcp 127.0.0.1 "${HOST_MAILPIT_SMTP_PORT:-1025}" 20
  host_wait_port_tcp 127.0.0.1 "${HOST_MAILPIT_HTTP_PORT:-8025}" 20

  docker compose -f "${ROOT_DIR}/infra/docker-compose.yml" ps
}

check_C02() {
  host_has_cmd pnpm || return "${EXIT_CHECK_TOOL_MISSING}"
  host_export_compose_env

  DATABASE_URL="${DIRECT_DATABASE_URL}" pnpm db:migrate
  DATABASE_URL="${DIRECT_DATABASE_URL}" pnpm --filter @tableflow/db seed
}

check_C03() {
  host_has_cmd pnpm || return "${EXIT_CHECK_TOOL_MISSING}"
  host_export_compose_env

  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm build
  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm typecheck
  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm lint
  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm test
  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm test:coverage --force
  ALLOW_DEGRADED_REDIS=false TURBO_UI=false NO_COLOR=1 CI=1 pnpm --filter @tableflow/db test:integration
}

check_C04() {
  host_has_cmd node || return "${EXIT_CHECK_TOOL_MISSING}"
  host_export_compose_env
  node "${ROOT_DIR}/scripts/lib/two-instance-ws-check.mjs"
}

check_C05() {
  host_has_cmd pnpm || return "${EXIT_CHECK_TOOL_MISSING}"
  host_export_compose_env
  PW_ALL_BROWSERS=1 TURBO_UI=false NO_COLOR=1 CI=1 pnpm test:e2e
}

check_C06() {
  host_has_cmd lighthouse || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd curl || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd node || return "${EXIT_CHECK_TOOL_MISSING}"

  host_start_app_stack "${ROOT_DIR}" "${HOST_RUN_DIR}"
  trap 'host_stop_bg_pids' RETURN

  local qr_sig
  qr_sig="$(host_fetch_t01_qr_sig 'http://127.0.0.1:4000')"
  local lh_url="http://127.0.0.1:3000/t/T01?venue=spiceco&k=${qr_sig}"
  local out_json="${HOST_RUN_DIR}/C06-lighthouse.json"

  lighthouse "${lh_url}" \
    --preset=perf \
    --form-factor=mobile \
    --throttling-method=simulate \
    --chrome-flags='--headless=new --no-sandbox --disable-dev-shm-usage' \
    --output=json \
    --output-path="${out_json}"

  node - "${out_json}" <<'EOF'
const fs = require('node:fs');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const audits = report.audits ?? {};
const lcpMs = Number(audits['largest-contentful-paint']?.numericValue ?? NaN);
const cls = Number(audits['cumulative-layout-shift']?.numericValue ?? NaN);
const tbtMs = Number(audits['total-blocking-time']?.numericValue ?? NaN);
const fcpMs = Number(audits['first-contentful-paint']?.numericValue ?? NaN);
console.log(JSON.stringify({ lcpMs, cls, tbtMs, fcpMs }));
if (!Number.isFinite(lcpMs) || lcpMs > 2000) throw new Error(`LCP ${lcpMs}ms > 2000ms budget`);
if (!Number.isFinite(cls) || cls > 0.05) throw new Error(`CLS ${cls} > 0.05 budget`);
if (!Number.isFinite(tbtMs) || tbtMs > 300) throw new Error(`TBT proxy ${tbtMs}ms > 300ms budget`);
EOF
}

check_C07() {
  host_has_cmd k6 || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd curl || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd node || return "${EXIT_CHECK_TOOL_MISSING}"
  host_export_compose_env

  node "${ROOT_DIR}/apps/api/dist/server.js" >"${HOST_RUN_DIR}/C07-api.log" 2>&1 &
  host_register_bg_pid "$!"
  trap 'host_stop_bg_pids' RETURN
  host_wait_http_ok 'http://127.0.0.1:4000/readyz' 30

  API_URL='http://127.0.0.1:4000' k6 run "${ROOT_DIR}/infra/k6/smoke.js"

  local qr_sig
  qr_sig="$(host_fetch_t01_qr_sig 'http://127.0.0.1:4000')"
  local hold_dur='8m45s'
  if [[ "${SOAK:-0}" == '1' ]]; then
    hold_dur='118m45s'
  fi

  K6_API_URL='http://127.0.0.1:4000' \
  K6_QR_SIG="${qr_sig}" \
  K6_HOLD_DURATION="${hold_dur}" \
    k6 run "${ROOT_DIR}/tests/load/k6-dining-flow.js"
}

check_C08() {
  host_has_cmd gitleaks || return "${EXIT_CHECK_TOOL_MISSING}"
  gitleaks detect --source "${ROOT_DIR}" --verbose --redact
}

check_C09() {
  host_has_cmd pnpm || return "${EXIT_CHECK_TOOL_MISSING}"
  pnpm audit --prod --audit-level=high
}

check_C10() {
  host_has_cmd semgrep || return "${EXIT_CHECK_TOOL_MISSING}"
  semgrep scan \
    --config auto \
    --config p/owasp-top-ten \
    --config p/typescript \
    --error \
    --exclude node_modules \
    --exclude .next \
    --exclude dist \
    --exclude coverage \
    "${ROOT_DIR}"
}

check_C11() {
  host_has_cmd trivy || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd docker || return "${EXIT_CHECK_TOOL_MISSING}"
  docker info >/dev/null 2>&1 || return 1

  trivy fs --scanners vuln,misconfig --severity HIGH,CRITICAL --exit-code 1 "${ROOT_DIR}"

  local target
  for target in api worker guest console; do
    local tag="tableflow-${target}:host-verify"
    docker build -f "${ROOT_DIR}/infra/docker/${target}.Dockerfile" -t "${tag}" "${ROOT_DIR}"
    trivy image --severity HIGH,CRITICAL --exit-code 1 "${tag}"
  done
}

check_C12() {
  host_has_cmd curl || return "${EXIT_CHECK_TOOL_MISSING}"
  local zap_mode=''
  if host_has_cmd zap-baseline.py; then
    zap_mode='cli'
  elif [[ -n "${ZAP_DOCKER_IMAGE:-}" ]] && host_has_cmd docker && docker info >/dev/null 2>&1; then
    zap_mode='docker'
  else
    return "${EXIT_CHECK_TOOL_MISSING}"
  fi

  host_start_app_stack "${ROOT_DIR}" "${HOST_RUN_DIR}"
  trap 'host_stop_bg_pids' RETURN

  if [[ "${zap_mode}" == 'cli' ]]; then
    zap-baseline.py -t 'http://127.0.0.1:3000/t/T01' -I -r "${HOST_RUN_DIR}/C12-zap-guest.html"
    zap-baseline.py -t 'http://127.0.0.1:4000/docs/json' -I -r "${HOST_RUN_DIR}/C12-zap-api.html"
  else
    docker run --rm --network host -v "${HOST_RUN_DIR}:/zap/wrk:rw" "${ZAP_DOCKER_IMAGE}" \
      zap-baseline.py -t 'http://127.0.0.1:3000/t/T01' -I -r 'C12-zap-guest.html'
    docker run --rm --network host -v "${HOST_RUN_DIR}:/zap/wrk:rw" "${ZAP_DOCKER_IMAGE}" \
      zap-baseline.py -t 'http://127.0.0.1:4000/docs/json' -I -r 'C12-zap-api.html'
  fi
}

check_C13() {
  host_has_cmd curl || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd node || return "${EXIT_CHECK_TOOL_MISSING}"

  host_start_app_stack "${ROOT_DIR}" "${HOST_RUN_DIR}"
  trap 'host_stop_bg_pids' RETURN

  local api_hdr guest_hdr console_hdr resolve_hdr
  api_hdr="$(curl -fsSI 'http://127.0.0.1:4000/readyz')"
  guest_hdr="$(curl -fsSI 'http://127.0.0.1:3000/t/T01')"
  console_hdr="$(curl -fsSI 'http://127.0.0.1:5173/')"

  local qr_sig
  qr_sig="$(host_fetch_t01_qr_sig 'http://127.0.0.1:4000')"
  resolve_hdr="$(curl -fsS -D - -o /dev/null \
    -X POST 'http://127.0.0.1:4000/v1/guest/sessions/resolve' \
    -H 'content-type: application/json' \
    -d "{\"venueSlug\":\"spiceco\",\"tableCode\":\"T01\",\"k\":\"${qr_sig}\",\"displayName\":\"CurlAudit\"}")"

  printf '%s\n---\n%s\n---\n%s\n---\n%s\n' "${api_hdr}" "${guest_hdr}" "${console_hdr}" "${resolve_hdr}"

  node - "${api_hdr}" "${guest_hdr}" "${console_hdr}" "${resolve_hdr}" <<'EOF'
const [apiHdr, guestHdr, consoleHdr, resolveHdr] = process.argv.slice(2);
const lower = (s) => s.toLowerCase();
for (const [name, h] of [['api', apiHdr], ['guest', guestHdr], ['console', consoleHdr]]) {
  const lh = lower(h);
  if (!lh.includes('x-content-type-options: nosniff')) {
    throw new Error(`${name} missing X-Content-Type-Options: nosniff`);
  }
  if (!lh.includes('referrer-policy:')) {
    throw new Error(`${name} missing Referrer-Policy`);
  }
}
const gh = lower(guestHdr);
if (!gh.includes('content-security-policy:') || !gh.includes('nonce-') || !gh.includes('frame-ancestors')) {
  throw new Error('guest missing CSP nonce or frame-ancestors policy');
}
if (!gh.includes('permissions-policy:')) {
  throw new Error('guest missing Permissions-Policy');
}
const rl = lower(resolveHdr);
if (!rl.includes('set-cookie: tf_guest=') || !rl.includes('httponly') || !rl.includes('samesite=')) {
  throw new Error('guest session Set-Cookie missing HttpOnly/SameSite attributes');
}
EOF
}

check_C14() {
  host_has_cmd node || return "${EXIT_CHECK_TOOL_MISSING}"

  local env_file="${ROOT_DIR}/.env"
  local s_sk s_wh r_id r_sec r_wh
  s_sk="$(host_read_dotenv_var "${env_file}" 'STRIPE_SECRET_KEY')"
  s_wh="$(host_read_dotenv_var "${env_file}" 'STRIPE_WEBHOOK_SECRET')"
  r_id="$(host_read_dotenv_var "${env_file}" 'RAZORPAY_KEY_ID')"
  r_sec="$(host_read_dotenv_var "${env_file}" 'RAZORPAY_KEY_SECRET')"
  r_wh="$(host_read_dotenv_var "${env_file}" 'RAZORPAY_WEBHOOK_SECRET')"

  if [[ -z "${s_sk}" || -z "${s_wh}" || -z "${r_id}" || -z "${r_sec}" || -z "${r_wh}" ]]; then
    host_log 'Payment test keys missing from environment/.env -> SKIPPED_NO_KEYS.'
    return "${EXIT_CHECK_NO_KEYS}"
  fi

  if ! node -e "Promise.all([import('stripe'), import('razorpay')]).catch(() => process.exit(1))"; then
    host_log 'stripe or razorpay SDK package not installed -> SKIPPED_TOOL_MISSING.'
    return "${EXIT_CHECK_TOOL_MISSING}"
  fi

  if ! host_has_cmd stripe; then
    host_log 'stripe CLI missing -> SKIPPED_TOOL_MISSING.'
    return "${EXIT_CHECK_TOOL_MISSING}"
  fi

  host_export_compose_env
  export STRIPE_SECRET_KEY="${s_sk}"
  export STRIPE_WEBHOOK_SECRET="${s_wh}"
  export RAZORPAY_KEY_ID="${r_id}"
  export RAZORPAY_KEY_SECRET="${r_sec}"
  export RAZORPAY_WEBHOOK_SECRET="${r_wh}"
  export PAYMENT_PROVIDER_DEFAULT='stripe'

  node "${ROOT_DIR}/apps/api/dist/server.js" >"${HOST_RUN_DIR}/C14-api.log" 2>&1 &
  host_register_bg_pid "$!"
  trap 'host_stop_bg_pids' RETURN
  host_wait_http_ok 'http://127.0.0.1:4000/readyz' 30

  node --import tsx "${ROOT_DIR}/scripts/payments-sandbox-check.ts"
}

check_C15() {
  host_has_cmd pg_dump || return "${EXIT_CHECK_TOOL_MISSING}"
  host_has_cmd psql || return "${EXIT_CHECK_TOOL_MISSING}"

  host_export_compose_env
  local pg_bin_dir
  pg_bin_dir="$(dirname "$(command -v pg_dump)")"

  local tmp_pg_bin=''
  cleanup_c15() {
    if [[ -n "${tmp_pg_bin}" ]]; then
      rm -rf "${tmp_pg_bin}"
    fi
  }
  trap cleanup_c15 RETURN

  if host_has_cmd docker && docker info >/dev/null 2>&1 \
    && [[ "$(docker inspect -f '{{.State.Running}}' tableflow-postgres 2>/dev/null || true)" == 'true' ]]; then
    tmp_pg_bin="$(mktemp -d /tmp/host-verify-pg-XXXXXX)"
    cat >"${tmp_pg_bin}/pg_dump" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
out_file=''
args=()
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -f)
      out_file="$2"
      shift 2
      ;;
    postgresql://*|postgres://*)
      args+=("$(printf '%s' "$1" | sed -E 's/@127\.0\.0\.1:[0-9]+/@127.0.0.1:5432/')")
      shift
      ;;
    *)
      args+=("$1")
      shift
      ;;
  esac
done
if [[ -n "${out_file}" ]]; then
  docker exec -i tableflow-postgres pg_dump "${args[@]}" > "${out_file}"
else
  docker exec -i tableflow-postgres pg_dump "${args[@]}"
fi
EOF
    cat >"${tmp_pg_bin}/psql" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
in_file=''
args=()
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -f)
      in_file="$2"
      shift 2
      ;;
    postgresql://*|postgres://*)
      args+=("$(printf '%s' "$1" | sed -E 's/@127\.0\.0\.1:[0-9]+/@127.0.0.1:5432/')")
      shift
      ;;
    *)
      args+=("$1")
      shift
      ;;
  esac
done
if [[ -n "${in_file}" ]]; then
  docker exec -i tableflow-postgres psql "${args[@]}" < "${in_file}"
else
  docker exec -i tableflow-postgres psql "${args[@]}"
fi
EOF
    chmod +x "${tmp_pg_bin}/pg_dump" "${tmp_pg_bin}/psql"
    pg_bin_dir="${tmp_pg_bin}"
  fi

  PG_BIN="${pg_bin_dir}" \
  DIRECT_DATABASE_URL="${DIRECT_DATABASE_URL}" \
    "${ROOT_DIR}/scripts/backup-restore-drill.sh"
}

check_C16() {
  if ! host_has_cmd docker || ! docker compose version >/dev/null 2>&1; then
    return "${EXIT_CHECK_TOOL_MISSING}"
  fi
  docker info >/dev/null 2>&1 || return 1

  export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-placeholder-prod-postgres-password-01}"
  export API_PUBLIC_URL="${API_PUBLIC_URL:-http://127.0.0.1:4000}"

  docker compose -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" config -q

  local project='tableflow-prod-smoke'
  local override_file
  override_file="$(mktemp /tmp/host-verify-prod-smoke-XXXXXX.yml)"
  cat >"${override_file}" <<EOF
services:
  api:
    environment:
      NODE_ENV: test
      DATABASE_URL: postgresql://tableflow:${POSTGRES_PASSWORD}@postgres:5432/tableflow
      DIRECT_DATABASE_URL: postgresql://tableflow:${POSTGRES_PASSWORD}@postgres:5432/tableflow
      REDIS_URL: redis://redis:6379
      JWT_ACCESS_SECRET: host-verify-prod-smoke-access-secret-32c-01
      JWT_REFRESH_SECRET: host-verify-prod-smoke-refresh-secret-32c-02
      GUEST_SESSION_SECRET: host-verify-prod-smoke-guest-secret-32c-03
      QR_KEY_ENCRYPTION_KEY: MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
      DATA_ENCRYPTION_KEY: MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
  worker:
    environment:
      NODE_ENV: test
      DATABASE_URL: postgresql://tableflow:${POSTGRES_PASSWORD}@postgres:5432/tableflow
      DIRECT_DATABASE_URL: postgresql://tableflow:${POSTGRES_PASSWORD}@postgres:5432/tableflow
      REDIS_URL: redis://redis:6379
      JWT_ACCESS_SECRET: host-verify-prod-smoke-access-secret-32c-01
      JWT_REFRESH_SECRET: host-verify-prod-smoke-refresh-secret-32c-02
      GUEST_SESSION_SECRET: host-verify-prod-smoke-guest-secret-32c-03
      QR_KEY_ENCRYPTION_KEY: MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
      DATA_ENCRYPTION_KEY: MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
EOF

  cleanup_c16() {
    docker compose -p "${project}" -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" -f "${override_file}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -f "${override_file}"
  }
  trap cleanup_c16 RETURN

  docker compose -p "${project}" -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" -f "${override_file}" build
  docker compose -p "${project}" -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" -f "${override_file}" up -d postgres redis
  docker compose -p "${project}" -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" -f "${override_file}" run --rm --no-deps api pnpm --filter @tableflow/db db:migrate
  docker compose -p "${project}" -f "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" -f "${override_file}" up -d --wait
  host_wait_http_ok 'http://127.0.0.1:4000/readyz' 60
  host_wait_http_ok 'http://127.0.0.1:3000' 60
  host_wait_http_ok 'http://127.0.0.1:5173' 60
}
