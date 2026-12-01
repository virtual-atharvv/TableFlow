import { describe, expect, it } from 'vitest';
import {
  isMaintenanceBlockedRequest,
  parseSentryDsn,
  reportSentryException,
  scrubSentryValue,
} from '../sentry.js';

describe('@tableflow/shared Sentry scrubbing and maintenance mode', () => {
  it('parses Sentry DSNs and scrubs PII, headers, emails, and ?k= QR secrets', async () => {
    const parsed = parseSentryDsn('https://publicKey123@o100.ingest.sentry.io/456789');
    expect(parsed).toEqual({
      envelopeUrl: 'https://o100.ingest.sentry.io/api/456789/envelope/',
      sentryKey: 'publicKey123',
      projectId: '456789',
    });

    const scrubbed = scrubSentryValue({
      authorization: 'Bearer secret-jwt',
      guestEmail: 'diner@example.com',
      message: 'Failed on /v/spiceco/t/T01?k=signed_qr_token for alice@example.com',
    }) as Record<string, unknown>;
    expect(scrubbed['authorization']).toBe('[REDACTED]');
    expect(scrubbed['guestEmail']).toBe('[REDACTED]');
    expect(scrubbed['message']).toContain('k=[REDACTED]');
    expect(scrubbed['message']).toContain('[REDACTED_EMAIL]');

    let capturedBody = '';
    const ok = await reportSentryException({
      dsn: 'https://publicKey123@o100.ingest.sentry.io/456789',
      service: 'tableflow-api',
      environment: 'staging',
      error: new Error('Failure for guest@example.com with Bearer tok_secret'),
      fetchFn: (async (_url, init) => {
        capturedBody = typeof init?.body === 'string' ? init.body : '';
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    expect(ok).toBe(true);
    expect(capturedBody).not.toContain('guest@example.com');
    expect(capturedBody).not.toContain('tok_secret');
  });

  it('allows operational, auth, admin, and webhook paths while blocking guest traffic during maintenance', () => {
    expect(isMaintenanceBlockedRequest('/healthz')).toBe(false);
    expect(isMaintenanceBlockedRequest('/readyz')).toBe(false);
    expect(isMaintenanceBlockedRequest('/v1/webhooks/stripe')).toBe(false);
    expect(isMaintenanceBlockedRequest('/v1/admin/settings')).toBe(false);
    expect(isMaintenanceBlockedRequest('/v1/auth/login')).toBe(false);
    expect(isMaintenanceBlockedRequest('/v1/public/venues/spiceco/menu')).toBe(true);
    expect(isMaintenanceBlockedRequest('/v1/guest/orders')).toBe(true);
  });
});
