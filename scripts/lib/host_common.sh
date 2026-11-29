#!/usr/bin/env bash
# Shared utilities, preflight checks, and report generation for scripts/host-verify.sh

# Prevent double-sourcing
if [[ -n "${HOST_COMMON_SH_LOADED:-}" ]]; then
  return 0
fi
readonly HOST_COMMON_SH_LOADED=1

readonly STATUS_PASS='PASS'
readonly STATUS_FAIL='FAIL'
readonly STATUS_SKIPPED_TOOL_MISSING='SKIPPED_TOOL_MISSING'
readonly STATUS_SKIPPED_NO_KEYS='SKIPPED_NO_KEYS'

readonly EXIT_CHECK_PASS=0
readonly EXIT_CHECK_TOOL_MISSING=10
readonly EXIT_CHECK_NO_KEYS=11

# Track background child PIDs started by checks so traps can reap cleanly.
declare -a HOST_VERIFY_BG_PIDS=()

host_log() {
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '[%s] %s\n' "${ts}" "$*"
}

host_warn() {
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '[%s] WARN: %s\n' "${ts}" "$*" >&2
}

host_register_bg_pid() {
  local pid="$1"
  HOST_VERIFY_BG_PIDS+=("${pid}")
}

host_stop_bg_pids() {
  local pid
  for pid in "${HOST_VERIFY_BG_PIDS[@]:-}"; do
    if [[ -n "${pid}" ]] && kill -0 "${pid}" >/dev/null 2>&1; then
      kill "${pid}" >/dev/null 2>&1 || true
      wait "${pid}" >/dev/null 2>&1 || true
    fi
  done
  HOST_VERIFY_BG_PIDS=()
}

host_has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

host_detect_os() {
  local id='unknown'
  local pretty='Unknown Linux'
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    id="$(. /etc/os-release && printf '%s' "${ID:-unknown}")"
    # shellcheck disable=SC1091
    pretty="$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-${id}}")"
  fi
  printf '%s|%s' "${id}" "${pretty}"
}

host_preflight() {
  local os_info os_id os_pretty
  os_info="$(host_detect_os)"
  os_id="${os_info%%|*}"
  os_pretty="${os_info#*|}"

  host_log "Host OS detected: ${os_pretty} (ID=${os_id})"
  if [[ "${os_id}" != 'kali' && "${os_id}" != 'debian' ]]; then
    host_warn "Expected Kali/Debian host; commands assume apt/pipx conventions."
  fi

  local missing=()
  local hints=()

  if ! host_has_cmd docker; then
    missing+=('docker')
    hints+=('sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 && sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"')
  elif ! docker compose version >/dev/null 2>&1; then
    missing+=('docker-compose-v2')
    hints+=('sudo apt-get install -y docker-compose-v2')
  elif ! docker info >/dev/null 2>&1; then
    host_warn 'Docker binary is present, but Docker daemon is unreachable (check: sudo systemctl start docker && newgrp docker).'
  fi

  if ! host_has_cmd node; then
    missing+=('node')
    hints+=('Install Node 22 LTS (e.g. via nvm: nvm install 22)')
  fi
  if ! host_has_cmd pnpm; then
    missing+=('pnpm')
    hints+=('corepack enable && corepack prepare pnpm@9.15.4 --activate')
  fi
  if ! host_has_cmd curl; then
    missing+=('curl')
    hints+=('sudo apt-get install -y curl')
  fi
  if ! host_has_cmd pg_dump || ! host_has_cmd psql; then
    missing+=('postgresql-client')
    hints+=('sudo apt-get install -y postgresql-client')
  fi
  if ! host_has_cmd k6; then
    missing+=('k6')
    hints+=('Download k6 Linux amd64 tarball from https://github.com/grafana/k6/releases and place k6 in /usr/local/bin/k6')
  fi
  if ! host_has_cmd lighthouse; then
    missing+=('lighthouse')
    hints+=('npm install -g lighthouse (or pnpm dlx lighthouse on networked host)')
  fi
  if ! host_has_cmd gitleaks; then
    missing+=('gitleaks')
    hints+=('sudo apt-get install -y gitleaks || install release tarball from https://github.com/gitleaks/gitleaks/releases')
  fi
  if ! host_has_cmd semgrep; then
    missing+=('semgrep')
    hints+=('sudo apt-get install -y pipx && pipx install semgrep')
  fi
  if ! host_has_cmd trivy; then
    missing+=('trivy')
    hints+=('Install Trivy deb/tarball from https://aquasecurity.github.io/trivy/ (or apt repository)')
  fi
  if ! host_has_cmd zap-baseline.py; then
    missing+=('zap-baseline.py')
    hints+=('sudo apt-get install -y zaproxy (or set ZAP_DOCKER_IMAGE=ghcr.io/zaproxy/zaproxy:stable)')
  fi
  if ! host_has_cmd shellcheck; then
    missing+=('shellcheck')
    hints+=('sudo apt-get install -y shellcheck')
  fi
  if ! host_has_cmd stripe; then
    missing+=('stripe')
    hints+=('Install Stripe CLI from https://docs.stripe.com/stripe-cli')
  fi

  if [[ "${#missing[@]}" -gt 0 ]]; then
    host_log "Preflight missing CLI tools (${#missing[@]}): ${missing[*]}"
    host_log "Install hints (host-verify.sh never runs sudo automatically):"
    local h
    for h in "${hints[@]}"; do
      printf '  -> %s\n' "${h}"
    done
  else
    host_log 'Preflight OK: all required host verification tools found in PATH.'
  fi
}

host_write_reports() {
  local run_dir="$1"
  local records_tsv="$2"
  local os_pretty="$3"
  local soak_mode="$4"

  node - "${run_dir}" "${records_tsv}" "${os_pretty}" "${soak_mode}" <<'EOF'
const fs = require('node:fs');
const path = require('node:path');

const [runDir, recordsTsv, osPretty, soakMode] = process.argv.slice(2);
const lines = fs.existsSync(recordsTsv)
  ? fs.readFileSync(recordsTsv, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0)
  : [];

const checks = lines.map((line) => {
  const [id, title, status, durationStr, evidencePath] = line.split('\t');
  return {
    id,
    title,
    status,
    durationSeconds: Number(durationStr || '0'),
    evidencePath,
  };
});

const totals = {
  total: checks.length,
  pass: checks.filter((c) => c.status === 'PASS').length,
  fail: checks.filter((c) => c.status === 'FAIL').length,
  skippedToolMissing: checks.filter((c) => c.status === 'SKIPPED_TOOL_MISSING').length,
  skippedNoKeys: checks.filter((c) => c.status === 'SKIPPED_NO_KEYS').length,
  unverified: checks.filter((c) => c.status !== 'PASS' && c.status !== 'FAIL').length,
};

const generatedAtUtc = new Date().toISOString();
const summaryJson = {
  generatedAtUtc,
  hostOs: osPretty,
  soakMode: soakMode === '1',
  note: 'SKIPPED_TOOL_MISSING and SKIPPED_NO_KEYS count strictly as UNVERIFIED, never PASS.',
  totals,
  checks,
};

fs.writeFileSync(
  path.join(runDir, 'summary.json'),
  `${JSON.stringify(summaryJson, null, 2)}\n`,
  'utf8',
);

const mdLines = [
  '# TableFlow Host Verification Summary',
  '',
  `- Generated (UTC): \`${generatedAtUtc}\``,
  `- Host OS: \`${osPretty}\``,
  `- Mode: \`${soakMode === '1' ? 'SOAK (2h k6)' : 'Standard (10m k6)'}\``,
  `- Policy: \`SKIPPED_TOOL_MISSING\` and \`SKIPPED_NO_KEYS\` count as **UNVERIFIED**, never \`PASS\`.`,
  '',
  `## Totals: \`PASS=${totals.pass}\` · \`FAIL=${totals.fail}\` · \`UNVERIFIED(SKIPPED)=${totals.unverified}\` (tool=${totals.skippedToolMissing}, keys=${totals.skippedNoKeys})`,
  '',
  '| ID | Check | Status | Duration (s) | Evidence |',
  '|---|---|---|---:|---|',
  ...checks.map(
    (c) => `| ${c.id} | ${c.title} | **${c.status}** | ${c.durationSeconds} | [${path.basename(c.evidencePath)}](${c.evidencePath}) |`,
  ),
  '',
];

fs.writeFileSync(path.join(runDir, 'summary.md'), mdLines.join('\n'), 'utf8');
EOF
}

host_read_dotenv_var() {
  local env_file="$1"
  local key="$2"
  local current="${!key:-}"
  if [[ -n "${current}" ]]; then
    printf '%s' "${current}"
    return 0
  fi
  if [[ ! -r "${env_file}" ]]; then
    return 0
  fi
  node -e '
    const fs = require("node:fs");
    const content = fs.readFileSync(process.argv[1], "utf8");
    const target = process.argv[2];
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx === -1) continue;
      const k = line.slice(0, idx).trim();
      if (k !== target) continue;
      let v = line.slice(idx + 1).trim();
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) {
        v = v.slice(1, -1);
      }
      process.stdout.write(v);
      process.exit(0);
    }
  ' "${env_file}" "${key}"
}
