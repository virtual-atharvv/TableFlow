import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { middleware } from './middleware.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Guest Next.js middleware security headers & per-request CSP nonce', () => {
  it('injects unique cryptographic nonces, frame-ancestors none, nosniff, and HSTS in non-dev mode', () => {
    const req = { headers: new Headers({ 'user-agent': 'vitest' }) } as unknown as NextRequest;

    vi.stubEnv('NODE_ENV', 'production');
    const r1 = middleware(req);
    const r2 = middleware(req);

    const csp1 = r1.headers.get('Content-Security-Policy') ?? '';
    const csp2 = r2.headers.get('Content-Security-Policy') ?? '';
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).toContain("'nonce-");
    expect(csp1).not.toContain("'unsafe-eval'");
    expect(csp1).not.toBe(csp2);
    expect(r1.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r1.headers.get('X-Frame-Options')).toBe('DENY');
    expect(r1.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(r1.headers.get('Permissions-Policy')).toContain('camera=()');
    expect(r1.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');

    vi.stubEnv('NODE_ENV', 'development');
    const devRes = middleware(req);
    expect(devRes.headers.get('Content-Security-Policy')).toContain("'unsafe-eval'");
    expect(devRes.headers.get('Strict-Transport-Security')).toBeNull();
  });
});
