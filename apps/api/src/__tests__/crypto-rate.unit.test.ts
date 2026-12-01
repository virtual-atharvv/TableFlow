import net from 'node:net';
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
import { isAllowedCorsOrigin } from '../lib/cors.js';
import { createLogger } from '../lib/logger.js';
import { MetricsRegistry } from '../lib/metrics.js';
import {
  createStationPrinterAdapter,
  InMemoryPrinterAdapter,
  NoopPrinterAdapter,
} from '../lib/printer.js';
import { buildTableQrUrl, haversineDistanceMeters, signGuestToken, verifyGuestToken } from '../lib/qr.js';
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
    const [ivPart, tagPart, dataPart] = cipher.split('.');
    const badIv = Buffer.alloc(8, 1).toString('base64url');
    const badTag = Buffer.alloc(8, 2).toString('base64url');
    expect(() => decryptField(`${badIv}.${tagPart}.${dataPart}`, key)).toThrow();
    expect(() => decryptField(`${ivPart}.${badTag}.${dataPart}`, key)).toThrow();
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

  it('resolves station printer adapters and delivers formatted ESC/POS payloads', async () => {
    const sampleTicket = {
      orderId: 'o-1',
      orderNumber: 'ORD-01',
      stationId: 'st-1',
      stationName: 'Tandoor',
      tableLabel: 'Table 01',
      items: [{ name: 'Paneer Tikka', qty: 2, course: 1, notes: 'extra smoky' }],
      printedAt: new Date('2026-11-30T12:00:00.000Z'),
    };

    const noop = createStationPrinterAdapter(null);
    expect(noop).toBeInstanceOf(NoopPrinterAdapter);
    await expect(noop.printTicket(sampleTicket)).resolves.toBeUndefined();
    expect(createStationPrinterAdapter('   ')).toBeInstanceOf(NoopPrinterAdapter);
    expect(createStationPrinterAdapter('printer.local:badport')).toBeInstanceOf(NoopPrinterAdapter);
    expect(createStationPrinterAdapter('printer.local:99999')).toBeInstanceOf(NoopPrinterAdapter);

    const memory = new InMemoryPrinterAdapter();
    expect(createStationPrinterAdapter('printer.local:9100', memory)).toBe(memory);
    await memory.printTicket(sampleTicket);
    expect(memory.printed[0]?.payload.toString('utf8')).toContain('NOTE: extra smoky');

    expect(createStationPrinterAdapter('printer.local').kind).toBe('escpos-tcp');

    const chunks: Buffer[] = [];
    const server = net.createServer((sock) => {
      sock.on('data', (d) => chunks.push(d));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => {
        resolve();
      }),
    );
    const addr = server.address();
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0;

    try {
      const tcpAdapter = createStationPrinterAdapter(`tcp://127.0.0.1:${port}`);
      await tcpAdapter.printTicket({
        ...sampleTicket,
        items: [{ name: 'Garlic Naan', qty: 1, course: 1, notes: null }],
      });
      const received = Buffer.concat(chunks).toString('utf8');
      expect(received).toContain('TABLEFLOW KITCHEN (TANDOOR)');
      expect(received).toContain('1x [C1] Garlic Naan');
    } finally {
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    }

    await expect(createStationPrinterAdapter(`127.0.0.1:${port}`).printTicket(sampleTicket)).rejects.toThrow();
  });

  it('builds path and subdomain QR URLs and enforces strict CORS origin matching', async () => {
    expect(buildTableQrUrl('https://menu.tableflow.com/', 'spiceco', 'T01', 'sig123')).toBe(
      'https://menu.tableflow.com/v/spiceco/t/T01?k=sig123',
    );
    expect(
      buildTableQrUrl('https://menu.tableflow.com', 'spiceco', 'T01', 'sig123', {
        mode: 'subdomain',
        baseDomain: 'tableflow.com',
      }),
    ).toBe('https://spiceco.tableflow.com/t/T01?k=sig123');

    const { ApiEnvSchema, parseEnv } = await import('@tableflow/shared');
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'production',
      APP_BASE_DOMAIN: 'tableflow.com',
      GUEST_URL_MODE: 'subdomain',
      API_PUBLIC_URL: 'https://api.tableflow.com',
      GUEST_PUBLIC_URL: 'https://tableflow.com',
      CONSOLE_PUBLIC_URL: 'https://console.tableflow.com',
      CORS_ALLOWED_ORIGINS: 'https://preview.tableflow.pages.dev',
      DATABASE_URL: 'postgresql://app@db:6432/tableflow',
      DATABASE_URL_DIRECT: 'postgresql://admin@db:5432/tableflow',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      GUEST_SESSION_SECRET: 'c'.repeat(32),
      QR_KEY_ENCRYPTION_KEY: 'd'.repeat(32),
      DATA_ENCRYPTION_KEY: 'e'.repeat(32),
    });

    expect(isAllowedCorsOrigin('https://spiceco.tableflow.com', env)).toBe(true);
    expect(isAllowedCorsOrigin('https://console.tableflow.com', env)).toBe(true);
    expect(isAllowedCorsOrigin('https://preview.tableflow.pages.dev', env)).toBe(true);
    expect(isAllowedCorsOrigin('https://eviltableflow.com', env)).toBe(false);
    expect(isAllowedCorsOrigin('http://spiceco.tableflow.com', env)).toBe(false);
    expect(isAllowedCorsOrigin(undefined, env)).toBe(false);
  });

  it('tracks W3C traceparent OTel context and validates k-anonymity HIBP PWNED check', async () => {
    const {
      parseOrCreateTraceContext,
      formatTraceparent,
      enterTraceContext,
      getActiveTraceContext,
    } = await import('../lib/tracing.js');
    const traceId = '0123456789abcdef0123456789abcdef';
    const parentSpanId = '0123456789abcdef';
    const ctx = parseOrCreateTraceContext(`00-${traceId}-${parentSpanId}-01`);
    expect(ctx.traceId).toBe(traceId);
    expect(ctx.parentSpanId).toBe(parentSpanId);
    expect(formatTraceparent(ctx)).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    enterTraceContext(ctx);
    expect(getActiveTraceContext()?.traceId).toBe(traceId);

    const { checkPasswordNotPwned } = await import('../routes/auth.js');
    // SHA-1 of 'Password123!' -> 2D94D14056D8F308339282D301D817D78A367930 -> suffix 14056D8F308339282D301D817D78A367930
    const { createHash } = await import('node:crypto');
    const sha1Suffix = createHash('sha1').update('BreachedPass123!', 'utf8').digest('hex').toUpperCase().slice(5);
    await expect(
      checkPasswordNotPwned('BreachedPass123!', true, (async () =>
        new Response(`${sha1Suffix}:42\r\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:1\r\n`, { status: 200 })) as typeof fetch),
    ).rejects.toThrow(/breach databases/);
    await expect(
      checkPasswordNotPwned('UniqueStrongPassphrase99!', true, (async () =>
        new Response('BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB:5\r\n', { status: 200 })) as typeof fetch),
    ).resolves.toBeUndefined();
  });
});
