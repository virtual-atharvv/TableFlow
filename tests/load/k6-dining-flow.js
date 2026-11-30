import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * TableFlow k6 Full Dining Load & Spike Scenario (§14 & §16 targets):
 * - 50 venues · 300 concurrent tables/venue peak · p95 reads <= 150 ms · p95 writes <= 300 ms
 * Run: K6_API_URL=http://localhost:4000 K6_QR_SIG=... k6 run tests/load/k6-dining-flow.js
 */
const peakHold = __ENV.K6_HOLD_DURATION || '';

export const options = peakHold
  ? {
      noCookiesReset: true,
      scenarios: {
        steady_dining_peak: {
          executor: 'ramping-vus',
          startVUs: 10,
          stages: [
            { duration: '30s', target: 150 },
            { duration: peakHold, target: 300 },
            { duration: '45s', target: 0 },
          ],
        },
      },
      thresholds: {
        'http_req_duration{kind:read}': ['p(95)<150'],
        'http_req_duration{kind:write}': ['p(95)<300'],
        http_req_failed: ['rate<0.01'],
      },
    }
  : {
      noCookiesReset: true,
      scenarios: {
        steady_dining_peak: {
          executor: 'ramping-vus',
          startVUs: 10,
          stages: [
            { duration: '30s', target: 150 },
            { duration: '2m', target: 300 },
            { duration: '30s', target: 0 },
          ],
        },
        dinner_rush_spike: {
          executor: 'ramping-vus',
          startTime: '3m10s',
          startVUs: 20,
          stages: [
            { duration: '15s', target: 600 },
            { duration: '45s', target: 600 },
            { duration: '15s', target: 0 },
          ],
        },
      },
      thresholds: {
        'http_req_duration{kind:read}': ['p(95)<150'],
        'http_req_duration{kind:write}': ['p(95)<300'],
        http_req_failed: ['rate<0.01'],
      },
    };

const baseUrl = __ENV.K6_API_URL || 'http://localhost:4000';
const venueSlug = __ENV.K6_VENUE_SLUG || 'spiceco';
const tableCode = __ENV.K6_TABLE_CODE || 'T01';
const qrSig = __ENV.K6_QR_SIG || '';

export default function () {
  const readyRes = http.get(`${baseUrl}/readyz`, { tags: { kind: 'read' } });
  check(readyRes, { 'readyz 200': (r) => r.status === 200 });

  const venueRes = http.get(`${baseUrl}/v1/public/venues/${venueSlug}`, { tags: { kind: 'read' } });
  check(venueRes, { 'venue 200': (r) => r.status === 200 });

  const menuRes = http.get(`${baseUrl}/v1/public/venues/${venueSlug}/menu`, {
    tags: { kind: 'read' },
  });
  check(menuRes, {
    'menu 200': (r) => r.status === 200,
    'menu budget < 120KB': (r) => r.body.length < 120 * 1024,
  });

  if (qrSig.length > 0) {
    const seq = (__VU - 1) * 1000 + __ITER;
    const simIp = `10.${(Math.floor(seq / 62500) % 240) + 1}.${Math.floor(seq / 250) % 250}.${(seq % 250) + 1}`;
    const resolveRes = http.post(
      `${baseUrl}/v1/guest/sessions/resolve`,
      JSON.stringify({ venueSlug, tableCode, k: qrSig, displayName: 'LoadGuest' }),
      {
        headers: { 'content-type': 'application/json', 'X-Forwarded-For': simIp },
        tags: { kind: 'write' },
      },
    );
    check(resolveRes, { 'session resolve ok': (r) => r.status === 200 });
  }

  sleep(1);
}
