#!/usr/bin/env bash
set -Eeuo pipefail

# Post-deploy smoke verification for live staging or production environments.
# Uses only curl + node (safe on minimal CI runners and operator machines).

API_URL="${API_URL:-}"
GUEST_URL="${GUEST_URL:-}"
CONSOLE_URL="${CONSOLE_URL:-}"
VENUE_SLUG="${VENUE_SLUG:-spiceco}"
SMOKE_WS="${SMOKE_WS:-0}"
WAIT_SECONDS="${WAIT_SECONDS:-60}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --api-url)
      API_URL="$2"
      shift 2
      ;;
    --guest-url)
      GUEST_URL="$2"
      shift 2
      ;;
    --console-url)
      CONSOLE_URL="$2"
      shift 2
      ;;
    --venue)
      VENUE_SLUG="$2"
      shift 2
      ;;
    --ws)
      SMOKE_WS=1
      shift
      ;;
    --wait-seconds)
      WAIT_SECONDS="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/post-deploy-smoke.sh --api-url URL --guest-url URL --console-url URL [--venue spiceco] [--ws]
Environment alternatives: API_URL, GUEST_URL, CONSOLE_URL, VENUE_SLUG, SMOKE_WS=1, WAIT_SECONDS=60
EOF
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

for required in API_URL GUEST_URL CONSOLE_URL; do
  if [[ -z "${!required}" ]]; then
    echo "ERROR: ${required} must be set." >&2
    exit 2
  fi
done

API_URL="${API_URL%/}"
GUEST_URL="${GUEST_URL%/}"
CONSOLE_URL="${CONSOLE_URL%/}"

wait_for_ok() {
  local url="$1"
  local label="$2"
  local elapsed=0
  while (( elapsed < WAIT_SECONDS )); do
    if curl -fsS --max-time 8 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
    elapsed=$((elapsed + 3))
  done
  echo "FAIL: ${label} did not return 2xx within ${WAIT_SECONDS}s (${url})" >&2
  return 1
}

echo "==> 1. API /healthz & /readyz (${API_URL})"
wait_for_ok "${API_URL}/healthz" 'API /healthz'
health_json="$(curl -fsS --max-time 10 "${API_URL}/healthz")"
ready_json="$(curl -fsS --max-time 10 "${API_URL}/readyz")"
node - "${health_json}" "${ready_json}" <<'EOF'
const [healthRaw, readyRaw] = process.argv.slice(2);
const health = JSON.parse(healthRaw);
const ready = JSON.parse(readyRaw);
if (health.status !== 'ok') {
  throw new Error(`Unexpected /healthz status: ${healthRaw}`);
}
if (ready.status !== 'ready') {
  throw new Error(`Unexpected /readyz status: ${readyRaw}`);
}
console.log('API health + readiness OK:', JSON.stringify({ health, ready }));
EOF

echo "==> 2. Guest SSR /readyz (${GUEST_URL})"
wait_for_ok "${GUEST_URL}/readyz" 'Guest /readyz'
guest_ready="$(curl -fsS --max-time 10 "${GUEST_URL}/readyz")"
echo "Guest /readyz OK: ${guest_ready}"

echo "==> 3. Public venue catalog + API CORS check (${VENUE_SLUG})"
venue_status="$(curl -sS -o /tmp/tf-smoke-venue.json -w '%{http_code}' --max-time 10 \
  -H "Origin: ${CONSOLE_URL}" \
  "${API_URL}/v1/public/venues/${VENUE_SLUG}")"
if [[ "${venue_status}" == '200' ]]; then
  node - /tmp/tf-smoke-venue.json "${VENUE_SLUG}" <<'EOF'
const fs = require('node:fs');
const [file, slug] = process.argv.slice(2);
const body = JSON.parse(fs.readFileSync(file, 'utf8'));
if (body.slug !== slug) {
  throw new Error(`Expected venue slug ${slug}, got ${body.slug}`);
}
console.log(`Public venue OK: ${body.name} (${body.currency})`);
EOF
elif [[ "${venue_status}" == '404' && "${VENUE_SLUG}" == 'spiceco' ]]; then
  echo "NOTE: /v1/public/venues/${VENUE_SLUG} returned 404 (venue not seeded yet on clean prod)."
else
  echo "FAIL: /v1/public/venues/${VENUE_SLUG} returned HTTP ${venue_status}" >&2
  exit 1
fi

cors_headers="$(curl -fsSI --max-time 10 -X OPTIONS \
  -H "Origin: ${CONSOLE_URL}" \
  -H 'Access-Control-Request-Method: GET' \
  "${API_URL}/v1/public/venues/${VENUE_SLUG}")"
node - "${cors_headers}" "${CONSOLE_URL}" <<'EOF'
const [rawHeaders, expectedOrigin] = process.argv.slice(2);
const lines = rawHeaders.toLowerCase();
if (lines.includes('access-control-allow-origin: *')) {
  throw new Error('SECURITY VIOLATION: Access-Control-Allow-Origin is wildcard *');
}
if (!rawHeaders.toLowerCase().includes(`access-control-allow-origin: ${expectedOrigin.toLowerCase()}`)) {
  console.warn(`Warning: CORS preflight did not echo ${expectedOrigin}; inspect CONSOLE_PUBLIC_URL/CORS_ALLOWED_ORIGINS`);
} else {
  console.log(`CORS origin allowlist verified for ${expectedOrigin}`);
}
EOF

echo "==> 4. Console SPA root, SPA rewrite fallback, & security headers (${CONSOLE_URL})"
console_headers="$(curl -fsSD - -o /tmp/tf-smoke-console.html --max-time 10 "${CONSOLE_URL}/")"
spa_fallback_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "${CONSOLE_URL}/orders")"
if [[ "${spa_fallback_code}" != '200' ]]; then
  echo "FAIL: Console SPA rewrite fallback /orders returned HTTP ${spa_fallback_code}" >&2
  exit 1
fi
node - "${console_headers}" /tmp/tf-smoke-console.html <<'EOF'
const fs = require('node:fs');
const [hdrRaw, htmlPath] = process.argv.slice(2);
const lower = hdrRaw.toLowerCase();
for (const required of ['x-content-type-options: nosniff', 'content-security-policy']) {
  if (!lower.includes(required)) {
    throw new Error(`Console response missing security header "${required}"`);
  }
}
const html = fs.readFileSync(htmlPath, 'utf8');
if (!html.includes('id="root"') && !html.toLowerCase().includes('<html')) {
  throw new Error('Console HTML response looks malformed');
}
console.log('Console SPA + security headers + /orders rewrite OK');
EOF

if [[ "${SMOKE_WS}" == '1' ]]; then
  echo "==> 5. Socket.IO WebSocket upgrade smoke check (${API_URL})"
  node - "${API_URL}" <<'EOF'
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const target = new URL(process.argv[2]);
const transport = target.protocol === 'https:' ? https : http;
const wsKey = crypto.randomBytes(16).toString('base64');

const req = transport.request({
  hostname: target.hostname,
  port: target.port || (target.protocol === 'https:' ? 443 : 80),
  path: '/socket.io/?EIO=4&transport=websocket',
  method: 'GET',
  headers: {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': wsKey,
  },
});

req.on('upgrade', (res, socket) => {
  console.log(`WebSocket upgrade OK: HTTP ${res.statusCode} ${res.statusMessage ?? ''}`);
  socket.destroy();
  process.exit(0);
});

req.on('response', (res) => {
  console.error(`WebSocket upgrade failed: HTTP ${res.statusCode}`);
  process.exit(1);
});

req.on('error', (err) => {
  console.error('WebSocket upgrade error:', err.message);
  process.exit(1);
});

req.setTimeout(10000, () => {
  req.destroy(new Error('WebSocket upgrade timed out after 10s'));
});
req.end();
EOF
fi

rm -f /tmp/tf-smoke-venue.json /tmp/tf-smoke-console.html
echo "ALL POST-DEPLOY SMOKE CHECKS PASSED."
