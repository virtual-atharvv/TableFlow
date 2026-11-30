import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');

const apiPublicUrl = process.env['API_PUBLIC_URL'] ?? 'http://localhost:4000';
const guestPublicUrl = process.env['GUEST_PUBLIC_URL'] ?? 'http://localhost:3000';
const consolePublicUrl = process.env['CONSOLE_PUBLIC_URL'] ?? 'http://localhost:5173';

const sharedEnv: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL:
    process.env['DATABASE_URL'] ??
    'postgresql://tableflow_app:tableflow_app@127.0.0.1:5432/tableflow',
  DIRECT_DATABASE_URL:
    process.env['DIRECT_DATABASE_URL'] ??
    'postgresql://tableflow:tableflow@127.0.0.1:5432/tableflow',
  REDIS_URL: process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6379',
  ALLOW_DEGRADED_REDIS: 'false',
  API_HOST: '0.0.0.0',
  API_PORT: '4000',
  API_PUBLIC_URL: apiPublicUrl,
  GUEST_PUBLIC_URL: guestPublicUrl,
  CONSOLE_PUBLIC_URL: consolePublicUrl,
  NEXT_PUBLIC_API_URL: process.env['NEXT_PUBLIC_API_URL'] ?? apiPublicUrl,
  VITE_API_URL: process.env['VITE_API_URL'] ?? apiPublicUrl,
  PAYMENT_PROVIDER_DEFAULT: 'mock',
  EMAIL_PROVIDER: 'mailpit',
  EMAIL_FROM: 'TableFlow <no-reply@example.com>',
  LOG_LEVEL: 'warn',
  JWT_ACCESS_SECRET:
    process.env['JWT_ACCESS_SECRET'] ??
    'ci-test-access-secret-must-be-at-least-32-chars-long-001',
  JWT_REFRESH_SECRET:
    process.env['JWT_REFRESH_SECRET'] ??
    'ci-test-refresh-secret-must-be-at-least-32-chars-long-002',
  GUEST_SESSION_SECRET:
    process.env['GUEST_SESSION_SECRET'] ??
    'ci-test-guest-secret-must-be-at-least-32-chars-long-003',
  QR_KEY_ENCRYPTION_KEY:
    process.env['QR_KEY_ENCRYPTION_KEY'] ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  DATA_ENCRYPTION_KEY:
    process.env['DATA_ENCRYPTION_KEY'] ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
};

export default defineConfig({
  testDir: './src',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    ...(process.env['PW_ALL_BROWSERS'] === '1'
      ? [
          {
            name: 'webkit',
            use: { ...devices['Desktop Safari'] },
          },
          {
            name: 'firefox',
            use: { ...devices['Desktop Firefox'] },
          },
        ]
      : []),
  ],
  webServer: [
    {
      command: 'node dist/server.js',
      cwd: path.join(ROOT_DIR, 'apps/api'),
      url: `${apiPublicUrl}/readyz`,
      reuseExistingServer: process.env['E2E_REUSE_SERVERS'] === '1',
      timeout: 30_000,
      env: sharedEnv,
    },
    {
      command: './node_modules/.bin/next start -p 3000 -H 0.0.0.0',
      cwd: path.join(ROOT_DIR, 'apps/guest'),
      url: guestPublicUrl,
      reuseExistingServer: process.env['E2E_REUSE_SERVERS'] === '1',
      timeout: 30_000,
      env: sharedEnv,
    },
    {
      command: './node_modules/.bin/vite preview --port 5173 --strictPort --host 0.0.0.0',
      cwd: path.join(ROOT_DIR, 'apps/console'),
      url: consolePublicUrl,
      reuseExistingServer: process.env['E2E_REUSE_SERVERS'] === '1',
      timeout: 30_000,
      env: sharedEnv,
    },
  ],
});
