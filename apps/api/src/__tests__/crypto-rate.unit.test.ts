import { describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { SignJWT } from 'jose';
import { requireActor, requireGuest, requireStaff } from '../plugins/auth.js';
import {
  base32Decode,
  base32Encode,
  blindIndex,
  computeTotpCode,
  decryptField,
  encryptField,
  generateOpaqueToken,
  generateTotpSecret,
  hashSecret,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifySecret,
  verifyTotpCode,
} from '../lib/crypto.js';
import { createLogger } from '../lib/logger.js';
import { MetricsRegistry } from '../lib/metrics.js';
import { haversineDistanceMeters, signGuestToken, verifyGuestToken } from '../lib/qr.js';
import { RateLimiter } from '../lib/rate-limit.js';
import { RedisManager } from '../lib/redis.js';

describe('API crypto, rate-limiter, redis, and metrics', () => {
  it('hashes and verifies secrets with Argon2id', async () => {
    const hashed = await hashSecret('SuperSecurePassword123!');
    expect(hashed).toContain('$argon2id$');
    expect(await verifySecret(hashed, 'SuperSecurePassword123!')).toBe(true);
    expect(await verifySecret(hashed, 'wrong')).toBe(false);
    expect(await verifySecret('malformed', 'wrong')).toBe(false);
  });

  it('encrypts/decrypts PII via AES-256-GCM and computes blind indexes', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const shortKey = 'short-dev-key';
    const cipher = encryptField('guest@example.com', key);
    expect(cipher).not.toContain('guest@example.com');
    expect(decryptField(cipher, key)).toBe('guest@example.com');
    expect(decryptField(encryptField('x', shortKey), shortKey)).toBe('x');
    expect(() => decryptField('bad', key)).toThrow();
    expect(blindIndex(' Guest@Example.COM ', key)).toBe(blindIndex('guest@example.com', key));
    expect(sha256Hex('abc')).toHaveLength(64);
    expect(generateOpaqueToken(16).length).toBeGreaterThan(10);
  });

  it('signs and verifies JWT access tokens and TOTP codes', async () => {
    const secret = 'test-jwt-access-secret-minimum-32-chars!!';
    const token = await signAccessToken(
      {
        kind: 'staff',
        userId: '019372a1-0000-7000-8000-000000000001',
        tenantId: '019372a1-0000-7000-8000-000000000002',
        venueId: null,
        role: 'owner',
        email: 'owner@spiceco.local',
        name: 'Owner',
        permissions: ['audit:view'],
      },
      secret,
      60,
    );
    const verified = await verifyAccessToken(token, secret);
    expect(verified.email).toBe('owner@spiceco.local');
    await expect(verifyAccessToken('invalid.jwt.token', secret)).rejects.toThrow();

    const malformedStaffJwt = await new SignJWT({ actor: { kind: 'staff', bad: true } })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('tableflow')
      .setAudience('tableflow-api')
      .setExpirationTime('60s')
      .sign(new TextEncoder().encode(secret));
    await expect(verifyAccessToken(malformedStaffJwt, secret)).rejects.toThrow(/Invalid token claims/);

    expect(base32Encode(Buffer.from('AB'))).toBe('IFBA');
    expect(base32Decode('IFBA====').toString('utf8')).toBe('AB');
    expect(() => base32Decode('!bad!')).toThrow(/Invalid base32/);
    expect(generateOpaqueToken().length).toBeGreaterThan(20);

    const totpSecret = generateTotpSecret();
    const now = 1_764_320_000_000;
    const code = computeTotpCode(totpSecret, now);
    expect(verifyTotpCode(totpSecret, code, now)).toBe(true);
    expect(verifyTotpCode(totpSecret, '000000', now + 180_000, 0)).toBe(false);
    expect(verifyTotpCode(totpSecret, 'bad', now)).toBe(false);
  });

  it('enforces fallback, memory bucket pruning (>10k keys), redis rate limits, and Prometheus metrics', async () => {
    const limiter = new RateLimiter(() => null);
    await limiter.enforce('test-key', { limit: 2, windowSeconds: 60 });
    await limiter.enforce('test-key', { limit: 2, windowSeconds: 60 });
    await expect(limiter.enforce('test-key', { limit: 2, windowSeconds: 60 })).rejects.toThrow(
      /Too many requests/,
    );

    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      for (let i = 0; i < 10_002; i += 1) {
        await limiter.consume(`bulk-${i}`, { limit: 5, windowSeconds: 1 });
      }
      dateSpy.mockReturnValue(1_010_000);
      const afterPrune = await limiter.consume('bulk-final', { limit: 5, windowSeconds: 1 });
      expect(afterPrune.allowed).toBe(true);
    } finally {
      dateSpy.mockRestore();
    }

    const mockRedis = {
      eval: vi.fn().mockResolvedValueOnce([1, 60]).mockRejectedValueOnce(new Error('redis down')),
    } as unknown as Redis;
    const redisLimiter = new RateLimiter(() => mockRedis);
    expect((await redisLimiter.consume('k1', { limit: 5, windowSeconds: 60 })).allowed).toBe(true);
    expect((await redisLimiter.consume('k1', { limit: 5, windowSeconds: 60 })).allowed).toBe(true);

    const metrics = new MetricsRegistry();
    metrics.recordHttpRequest('GET', '/healthz', 200);
    metrics.setWsConnectionsActive(3);
    metrics.incOutboxPublished(5);
    const out = metrics.renderPrometheus();
    expect(out).toContain('tableflow_http_requests_total');
    expect(out).toContain('tableflow_ws_connections_active 3');
    expect(out).toContain('tableflow_outbox_events_published_total 5');
  });

  it('reports RedisManager degraded vs down when unreachable', async () => {
    const logger = createLogger('silent');
    const degradedMgr = new RedisManager('redis://127.0.0.1:63999', true, logger);
    expect(await degradedMgr.connect()).toBe('degraded');
    expect(degradedMgr.getClient()).toBeNull();
    expect(await degradedMgr.checkHealth()).toBe('degraded');
    await degradedMgr.close();

    const strictMgr = new RedisManager('redis://127.0.0.1:63999', false, logger);
    expect(await strictMgr.connect()).toBe('down');
    expect(await strictMgr.checkHealth()).toBe('down');
  });

  it('verifies guest JWTs, rejects malformed claims/signatures, and measures geofence distance', async () => {
    const secret = 'test-guest-session-secret-minimum-32-chars!!';
    const token = await signGuestToken(
      {
        kind: 'guest',
        tenantId: '019372a1-0000-7000-8000-000000000001',
        venueId: '019372a1-0000-7000-8000-000000000002',
        tableId: '019372a1-0000-7000-8000-000000000003',
        sessionId: '019372a1-0000-7000-8000-000000000004',
        participantId: '019372a1-0000-7000-8000-000000000005',
        isHost: true,
        displayName: 'Host',
      },
      secret,
      60,
    );
    const verified = await verifyGuestToken(token, secret);
    expect(verified.participantId).toBe('019372a1-0000-7000-8000-000000000005');

    await expect(verifyGuestToken('not.a.jwt', secret)).rejects.toThrow();

    const malformedClaimsJwt = await new SignJWT({ actor: { kind: 'guest', bad: true } })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('tableflow')
      .setAudience('tableflow-guest')
      .setExpirationTime('60s')
      .sign(new TextEncoder().encode(secret));
    await expect(verifyGuestToken(malformedClaimsJwt, secret)).rejects.toThrow(
      /Invalid guest session claims/,
    );

    expect(haversineDistanceMeters(12.9716, 77.5946, 12.9716, 77.5946)).toBeCloseTo(0, 2);
    expect(haversineDistanceMeters(12.9716, 77.5946, 28.6139, 77.209)).toBeGreaterThan(1_000_000);
  });

  it('narrows guest, actor, and staff request contexts or fails closed cleanly', () => {
    const emptyReq = {} as FastifyRequest;
    expect(() => requireGuest(emptyReq)).toThrow(/Guest session required/);
    expect(() => requireActor(emptyReq)).toThrow(/Unauthorized/);
    expect(() => requireStaff(emptyReq)).toThrow(/Signed-in staff user required/);
    expect(() => requireStaff(emptyReq, { httpStatus: 401, message: 'Custom' })).toThrow(/Custom/);

    const withGuest = { guest: { participantId: 'p1' } } as unknown as FastifyRequest;
    expect(requireGuest(withGuest).participantId).toBe('p1');

    const withStaff = { actor: { kind: 'staff', userId: 'u1' } } as unknown as FastifyRequest;
    expect(requireActor(withStaff)).toMatchObject({ kind: 'staff' });
    expect(requireStaff(withStaff).userId).toBe('u1');
  });
});
