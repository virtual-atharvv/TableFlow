import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 5,
  duration: '15s',
  thresholds: {
    http_req_duration: ['p(95)<150'],
    http_req_failed: ['rate<0.01'],
  },
};

const baseUrl = __ENV.API_URL || 'http://localhost:4000';

export default function () {
  const res = http.get(`${baseUrl}/readyz`);
  check(res, {
    'status is 200': (r) => r.status === 200,
  });
  sleep(0.5);
}
