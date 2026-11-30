#!/usr/bin/env bash
set -Eeuo pipefail

# Offline stub-binary test harness for scripts/host-verify.sh.
# Proves PASS, FAIL, SKIPPED_TOOL_MISSING, SKIPPED_NO_KEYS, --list, and --clean semantics.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TMP_BASE="$(mktemp -d /tmp/host-verify-test-XXXXXX)"
trap 'rm -rf "${TMP_BASE}"' EXIT

PASS_DIR="${TMP_BASE}/run-pass"
FAIL_DIR="${TMP_BASE}/run-fail"
SKIP_DIR="${TMP_BASE}/run-skip"
STUB_BIN="${TMP_BASE}/bin"
FAKE_ROOT="${TMP_BASE}/repo"

mkdir -p "${STUB_BIN}" "${FAKE_ROOT}/infra/docker" "${FAKE_ROOT}/infra/prod" "${FAKE_ROOT}/infra/k6" \
  "${FAKE_ROOT}/tests/load" "${FAKE_ROOT}/scripts/lib" "${FAKE_ROOT}/apps/api/dist" \
  "${FAKE_ROOT}/apps/guest" "${FAKE_ROOT}/apps/console"

cp "${ROOT_DIR}/infra/docker-compose.yml" "${FAKE_ROOT}/infra/docker-compose.yml"
cp "${ROOT_DIR}/infra/prod/docker-compose.prod.yml" "${FAKE_ROOT}/infra/prod/docker-compose.prod.yml"
cp "${ROOT_DIR}/scripts/backup-restore-drill.sh" "${FAKE_ROOT}/scripts/backup-restore-drill.sh"
touch "${FAKE_ROOT}/infra/k6/smoke.js" "${FAKE_ROOT}/tests/load/k6-dining-flow.js" "${FAKE_ROOT}/apps/api/dist/server.js"

# Empty .env inside FAKE_ROOT so C14 sees no keys -> SKIPPED_NO_KEYS
: > "${FAKE_ROOT}/.env"

# Stub binaries
cat >"${STUB_BIN}/docker" <<'EOF'
#!/usr/bin/env bash
if [[ "${STUB_DOCKER_FAIL:-0}" == '1' && "$*" == *"up -d"* ]]; then
  echo "simulated docker up failure" >&2
  exit 1
fi
exit 0
EOF

cat >"${STUB_BIN}/gitleaks" <<'EOF'
#!/usr/bin/env bash
if [[ "${STUB_GITLEAKS_FAIL:-0}" == '1' ]]; then
  echo "simulated secret leak" >&2
  exit 1
fi
echo "no leaks found"
exit 0
EOF

cat >"${STUB_BIN}/pnpm" <<'EOF'
#!/usr/bin/env bash
if [[ "${STUB_AUDIT_FAIL:-0}" == '1' ]]; then
  exit 1
fi
if [[ "${STUB_MIGRATE_FAIL:-0}" == '1' && "$*" == *'db:migrate'* ]]; then
  exit 1
fi
exit 0
EOF

cat >"${STUB_BIN}/pg_dump" <<'EOF'
#!/usr/bin/env bash
while [[ "$#" -gt 0 ]]; do
  if [[ "$1" == '-f' ]]; then
    printf 'SELECT 1;\n' > "$2"
    shift 2
  else
    shift
  fi
done
EOF

cat >"${STUB_BIN}/psql" <<'EOF'
#!/usr/bin/env bash
echo '{"tenants":1,"rls_policies":58}'
EOF

chmod +x "${STUB_BIN}/docker" "${STUB_BIN}/gitleaks" "${STUB_BIN}/pnpm" "${STUB_BIN}/pg_dump" "${STUB_BIN}/psql"

# Spin up tiny ephemeral HTTP/TCP servers for C01 MinIO & Mailpit healthchecks
node -e '
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const minio = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });
const smtp = net.createServer((s) => s.end());
const ui = net.createServer((s) => s.end());
minio.listen(0, "127.0.0.1", () => {
  smtp.listen(0, "127.0.0.1", () => {
    ui.listen(0, "127.0.0.1", () => {
      fs.writeFileSync(process.argv[1], JSON.stringify({
        minioPort: minio.address().port,
        smtpPort: smtp.address().port,
        uiPort: ui.address().port,
      }));
    });
  });
});
setInterval(() => {}, 10000);
' "${TMP_BASE}/ports.json" &
STUB_NET_PID=$!
trap 'kill "${STUB_NET_PID}" >/dev/null 2>&1 || true; rm -rf "${TMP_BASE}"' EXIT

while [[ ! -s "${TMP_BASE}/ports.json" ]]; do sleep 0.05; done
read -r STUB_MINIO_PORT STUB_SMTP_PORT STUB_UI_PORT < <(
  node -e 'const p = JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); console.log(p.minioPort, p.smtpPort, p.uiPort);' "${TMP_BASE}/ports.json"
)
export HOST_MINIO_HEALTH_URL="http://127.0.0.1:${STUB_MINIO_PORT}/minio/health/live"
export HOST_MAILPIT_SMTP_PORT="${STUB_SMTP_PORT}"
export HOST_MAILPIT_HTTP_PORT="${STUB_UI_PORT}"

# 1. --list test
list_out="$("${ROOT_DIR}/scripts/host-verify.sh" --list)"
grep -q '^C01' <<<"${list_out}"
grep -q '^C16' <<<"${list_out}"

# 2. PASS + SKIPPED_NO_KEYS + --clean path
PATH="${STUB_BIN}:/usr/bin:/bin:$(dirname "$(command -v node)")" \
  HOST_VERIFY_ROOT="${FAKE_ROOT}" \
  HOST_RUN_DIR="${PASS_DIR}" \
  "${ROOT_DIR}/scripts/host-verify.sh" --clean --only C01,C02,C08,C09,C14,C15

node - "${PASS_DIR}/summary.json" "${PASS_DIR}/summary.md" <<'EOF'
const fs = require('node:fs');
const summary = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const md = fs.readFileSync(process.argv[3], 'utf8');
const byId = Object.fromEntries(summary.checks.map((c) => [c.id, c]));
for (const id of ['C01', 'C02', 'C08', 'C09', 'C15']) {
  if (byId[id]?.status !== 'PASS') throw new Error(`Expected ${id}=PASS, got ${byId[id]?.status}`);
  if (!fs.existsSync(byId[id].evidencePath)) throw new Error(`Missing log ${byId[id].evidencePath}`);
}
if (byId['C14']?.status !== 'SKIPPED_NO_KEYS') {
  throw new Error(`Expected C14=SKIPPED_NO_KEYS, got ${byId['C14']?.status}`);
}
if (summary.totals.unverified !== 1 || summary.totals.pass !== 5 || summary.totals.fail !== 0) {
  throw new Error(`Unexpected totals: ${JSON.stringify(summary.totals)}`);
}
if (!md.includes('UNVERIFIED') || !md.includes('SKIPPED_NO_KEYS')) {
  throw new Error('summary.md must explicitly mark SKIPPED as UNVERIFIED');
}
EOF

# 3. FAIL path must exit non-zero and record FAIL (including non-final step failures)
set +e
PATH="${STUB_BIN}:/usr/bin:/bin:$(dirname "$(command -v node)")" \
  STUB_GITLEAKS_FAIL=1 \
  STUB_MIGRATE_FAIL=1 \
  HOST_VERIFY_ROOT="${FAKE_ROOT}" \
  HOST_RUN_DIR="${FAIL_DIR}" \
  "${ROOT_DIR}/scripts/host-verify.sh" --only C01,C02,C08
fail_rc=$?
set -e
if (( fail_rc == 0 )); then
  echo 'Expected non-zero exit when C02/C08 fail' >&2
  exit 1
fi
node - "${FAIL_DIR}/summary.json" <<'EOF'
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const byId = Object.fromEntries(s.checks.map((c) => [c.id, c]));
if (
  byId['C01']?.status !== 'PASS' ||
  byId['C02']?.status !== 'FAIL' ||
  byId['C08']?.status !== 'FAIL' ||
  s.totals.fail !== 2
) {
  throw new Error(`Unexpected fail summary: ${JSON.stringify(s)}`);
}
EOF

# 4. SKIPPED_TOOL_MISSING path (isolated PATH lacking gitleaks/semgrep/trivy/lighthouse/k6/zap-baseline.py)
MIN_BIN="${TMP_BASE}/minbin"
mkdir -p "${MIN_BIN}"
ln -sf "$(command -v bash)" "${MIN_BIN}/bash"
ln -sf "$(command -v date)" "${MIN_BIN}/date"
ln -sf "$(command -v mktemp)" "${MIN_BIN}/mktemp"
ln -sf "$(command -v rm)" "${MIN_BIN}/rm"
ln -sf "$(command -v mkdir)" "${MIN_BIN}/mkdir"
ln -sf "$(command -v dirname)" "${MIN_BIN}/dirname"
ln -sf "$(command -v cat)" "${MIN_BIN}/cat"
ln -sf "$(command -v node)" "${MIN_BIN}/node"

PATH="${MIN_BIN}" \
  HOST_VERIFY_ROOT="${FAKE_ROOT}" \
  HOST_RUN_DIR="${SKIP_DIR}" \
  "${ROOT_DIR}/scripts/host-verify.sh" --only C06,C07,C08,C10,C11,C12

node - "${SKIP_DIR}/summary.json" <<'EOF'
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const c of s.checks) {
  if (c.status !== 'SKIPPED_TOOL_MISSING') {
    throw new Error(`Expected ${c.id}=SKIPPED_TOOL_MISSING, got ${c.status}`);
  }
}
if (s.totals.pass !== 0 || s.totals.unverified !== 6 || s.totals.skippedToolMissing !== 6) {
  throw new Error(`Skipped tools counted wrong: ${JSON.stringify(s.totals)}`);
}
EOF

echo 'HOST_VERIFY_HARNESS_OK pass=5 fail=1 skipped_no_keys=1 skipped_tool_missing=6'
