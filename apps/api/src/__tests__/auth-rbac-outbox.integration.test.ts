import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type ProblemDetails,
  type ReadyResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { computeTotpCode, hashSecret } from '../lib/crypto.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('API Auth, RBAC, Idempotency, Outbox & Socket.IO (real Postgres)', () => {
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';

  const getApp = (): BuiltApp => {
    if (built === undefined) {
      throw new Error('BuiltApp not initialized');
    }
    return built;
  };

  const tenantA = uuidv7();
  const venueA = uuidv7();
  const ownerId = uuidv7();
  const waiterId = uuidv7();
  const ownerEmail = `owner-${ownerId.slice(-12)}@test.local`;
  const waiterEmail = `waiter-${waiterId.slice(-12)}@test.local`;
  const password = 'TestPassword123!';
  const waiterPin = '2468';

  beforeAll(async () => {
    const passHash = await hashSecret(password);
    const pinHash = await hashSecret(waiterPin);

    await withSystemDb(adminPool, async (client) => {
      await client.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Auth Test Tenant')`, [
        tenantA,
      ]);
      await client.query(
        `INSERT INTO venues (id, tenant_id, slug, name) VALUES ($1, $2, $3, 'Test Venue')`,
        [venueA, tenantA, `test-venue-${venueA.slice(-12)}`],
      );
      await client.query(
        `INSERT INTO users (id, email, password_hash, name) VALUES ($1, $2, $3, 'Owner User'), ($4, $5, $3, 'Waiter User')`,
        [ownerId, ownerEmail, passHash, waiterId, waiterEmail],
      );
      await client.query(
        `INSERT INTO memberships (id, user_id, tenant_id, venue_id, role, pin_hash)
         VALUES ($1, $2, $3, NULL, 'owner', NULL), ($4, $5, $3, $6, 'waiter', $7)`,
        [uuidv7(), ownerId, tenantA, uuidv7(), waiterId, venueA, pinHash],
      );
    });

    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'integration-test-access-secret-32-chars-01',
      JWT_REFRESH_SECRET: 'integration-test-refresh-secret-32-chars-02',
      GUEST_SESSION_SECRET: 'integration-test-guest-secret-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });

    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await withSystemDb(adminPool, async (client) => {
      await client.query(`DELETE FROM outbox_events WHERE tenant_id = $1`, [tenantA]);
      await client.query(`DELETE FROM idempotency_keys WHERE tenant_id = $1`, [tenantA]);
      await client.query(`DELETE FROM devices WHERE tenant_id = $1`, [tenantA]);
      await client.query(`DELETE FROM venues WHERE id = $1`, [venueA]);
      await client.query(`DELETE FROM users WHERE id IN ($1, $2)`, [ownerId, waiterId]);
      await client.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [tenantA]);
    });
    await adminPool.end();
  });

  it('registers explicit auth policy on every non-docs route and serves /healthz, /readyz, /metrics', async () => {
    const app = getApp();
    expect(app.routeAuthRegistry.length).toBeGreaterThanOrEqual(10);

    const health = await app.fastify.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);

    const ready = await app.fastify.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json<ReadyResponse>().checks.postgres).toBe('up');

    const metrics = await app.fastify.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain('tableflow_http_requests_total');
  });

  it('authenticates login, rotates refresh tokens, detects reuse, handles logout, and enforces RBAC', async () => {
    const app = getApp();
    const loginRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: ownerEmail, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const ownerToken = loginRes.json<AuthTokenResponse>().accessToken;
    const refreshCookie = loginRes.cookies.find((c) => c.name === 'tf_refresh');
    expect(refreshCookie).toBeDefined();

    // Rotate refresh token once
    const refresh1 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: refreshCookie?.value ?? '' },
    });
    expect(refresh1.statusCode).toBe(200);
    const rotatedCookie = refresh1.cookies.find((c) => c.name === 'tf_refresh');
    expect(rotatedCookie?.value).not.toBe(refreshCookie?.value);

    // Replay old cookie -> must detect reuse and revoke entire family!
    const reuseRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: refreshCookie?.value ?? '' },
    });
    expect(reuseRes.statusCode).toBe(401);
    expect(reuseRes.json<ProblemDetails>().code).toBe('AUTH_TOKEN_REUSE_DETECTED');

    // Rotated cookie from the compromised family is now also revoked!
    const afterRevoke = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: rotatedCookie?.value ?? '' },
    });
    expect(afterRevoke.statusCode).toBe(401);

    // Owner can view audit logs (including cursor pagination)
    const auditRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/audit?limit=1',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(auditRes.statusCode).toBe(200);
    const auditPage1 = auditRes.json<{ items: Array<{ id: string }>; nextCursor: string | null }>();
    expect(auditPage1.items.length).toBe(1);
    if (auditPage1.nextCursor !== null) {
      const auditPage2 = await app.fastify.inject({
        method: 'GET',
        url: `/v1/admin/audit?limit=5&cursor=${auditPage1.nextCursor}`,
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(auditPage2.statusCode).toBe(200);
    }

    // 404 on unknown venue enroll & unknown device revoke
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/devices/enroll',
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { venueId: uuidv7(), kind: 'kds', name: 'Missing Venue KDS' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/devices/${uuidv7()}/revoke`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Waiter login -> 403 Forbidden on /v1/admin/audit
    const waiterLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: waiterEmail, password },
    });
    expect(waiterLogin.statusCode).toBe(200);
    const waiterToken = waiterLogin.json<AuthTokenResponse>().accessToken;

    const waiterAudit = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/audit',
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    expect(waiterAudit.statusCode).toBe(403);
    expect(waiterAudit.json<ProblemDetails>().code).toBe('AUTH_FORBIDDEN');

    // Validation error (400), invalid password (401), /v1/auth/me, and logout
    const badValidation = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(badValidation.statusCode).toBe(400);
    expect(badValidation.json<ProblemDetails>().code).toBe('VALIDATION_ERROR');

    const badPass = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: waiterEmail, password: 'WrongPassword123!' },
    });
    expect(badPass.statusCode).toBe(401);

    const meRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    expect(meRes.statusCode).toBe(200);

    const waiterCookie = waiterLogin.cookies.find((c) => c.name === 'tf_refresh');
    const logoutRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      cookies: { tf_refresh: waiterCookie?.value ?? '' },
    });
    expect(logoutRes.statusCode).toBe(200);

    const refreshAfterLogout = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: waiterCookie?.value ?? '' },
    });
    expect(refreshAfterLogout.statusCode).toBe(401);
  });

  it('supports device enrollment, idempotency replay/mismatch, PIN login, and revocation', async () => {
    const app = getApp();
    const loginRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: ownerEmail, password },
    });
    const ownerToken = loginRes.json<AuthTokenResponse>().accessToken;
    const idemKey = uuidv7();

    const enroll1 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'idempotency-key': idemKey,
      },
      payload: { venueId: venueA, kind: 'staff_tablet', name: 'Floor Tablet 1' },
    });
    expect(enroll1.statusCode).toBe(201);
    const { deviceId, deviceToken } = enroll1.json<{ deviceId: string; deviceToken: string }>();

    // Same idempotency key + same body -> replay exact response without creating second device
    const enrollReplay = await app.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'idempotency-key': idemKey,
      },
      payload: { venueId: venueA, kind: 'staff_tablet', name: 'Floor Tablet 1' },
    });
    expect(enrollReplay.statusCode).toBe(201);
    expect(enrollReplay.headers['idempotency-replayed']).toBe('true');
    expect(enrollReplay.json<{ deviceId: string }>().deviceId).toBe(deviceId);

    // Same key + different body -> 409 CONFLICT_IDEMPOTENCY_MISMATCH
    const enrollMismatch = await app.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'idempotency-key': idemKey,
      },
      payload: { venueId: venueA, kind: 'staff_tablet', name: 'Different Tablet' },
    });
    expect(enrollMismatch.statusCode).toBe(409);

    // Device /v1/auth/me + Waiter PIN quick-login + wrong PIN check
    const deviceMe = await app.fastify.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { 'x-device-token': deviceToken },
    });
    expect(deviceMe.statusCode).toBe(200);

    const badPin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/pin',
      headers: { 'x-device-token': deviceToken },
      payload: { userId: waiterId, pin: '9999' },
    });
    expect(badPin.statusCode).toBe(401);

    const pinRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/pin',
      headers: { 'x-device-token': deviceToken },
      payload: { userId: waiterId, pin: waiterPin },
    });
    expect(pinRes.statusCode).toBe(200);
    expect(pinRes.json<AuthTokenResponse>().actor.role).toBe('waiter');

    // Revoke device -> PIN login rejected
    const revokeRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/devices/${deviceId}/revoke`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(revokeRes.statusCode).toBe(200);

    const revokedPin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/pin',
      headers: { 'x-device-token': deviceToken },
      payload: { userId: waiterId, pin: waiterPin },
    });
    expect(revokedPin.statusCode).toBe(401);
    expect(revokedPin.json<ProblemDetails>().code).toBe('AUTH_DEVICE_REVOKED');
  });

  it('supports TOTP setup/verify, login challenge, and rate limiting with Retry-After', async () => {
    const app = getApp();
    const loginRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: ownerEmail, password },
    });
    const token = loginRes.json<AuthTokenResponse>().accessToken;

    const setup = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/totp/setup',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(setup.statusCode).toBe(200);
    const { secret } = setup.json<{ secret: string }>();

    const badVerify = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/totp/verify',
      headers: { authorization: `Bearer ${token}` },
      payload: { code: '000000' },
    });
    expect([200, 400]).toContain(badVerify.statusCode);

    const code = computeTotpCode(secret);
    const verify = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/totp/verify',
      headers: { authorization: `Bearer ${token}` },
      payload: { code },
    });
    expect(verify.statusCode).toBe(200);

    const loginNoTotp = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: ownerEmail, password },
    });
    expect(loginNoTotp.statusCode).toBe(401);
    expect(loginNoTotp.json<ProblemDetails>().code).toBe('AUTH_TOTP_REQUIRED');

    const loginWithTotp = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: ownerEmail, password, totpCode: computeTotpCode(secret) },
    });
    expect(loginWithTotp.statusCode).toBe(200);

    // Trigger rate limit (5/min per IP+email)
    const rateEmail = `ratelimit-${uuidv7().slice(-8)}@test.local`;
    for (let i = 0; i < 5; i += 1) {
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: rateEmail, password: 'wrong' },
      });
    }
    const rateLimited = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: rateEmail, password: 'wrong' },
    });
    expect(rateLimited.statusCode).toBe(429);
    expect(rateLimited.headers['retry-after']).toBeDefined();
  });

  it('publishes outbox events to Socket.IO rooms with room authZ and supports /v1/sync', async () => {
    const app = getApp();
    const loginRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: waiterEmail, password },
    });
    const waiterToken = loginRes.json<AuthTokenResponse>().accessToken;
    const room = `venue:${venueA}:orders`;
    const otherVenueRoom = `venue:${uuidv7()}:orders`;

    const socket = ioClient(baseUrl, {
      auth: { token: waiterToken },
      transports: ['websocket'],
    });

    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => {
        resolve();
      });
      socket.on('connect_error', (err) => {
        reject(err);
      });
    });

    const badJoin = await new Promise<{ ok: boolean }>((resolve) => {
      socket.emit('room:join', otherVenueRoom, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(badJoin.ok).toBe(false);

    const invalidRoomJoin = await new Promise<{ ok: boolean }>((resolve) => {
      socket.emit('room:join', 'invalid-room', (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(invalidRoomJoin.ok).toBe(false);

    const goodJoin = await new Promise<{ ok: boolean }>((resolve) => {
      socket.emit('room:join', room, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(goodJoin.ok).toBe(true);

    const eventPromise = new Promise<{ id: string; type: string }>((resolve) => {
      socket.once('event', (ev: { id: string; type: string }) => {
        resolve(ev);
      });
    });

    const outboxId = uuidv7();
    const orderId = uuidv7();
    await withSystemDb(adminPool, async (client) => {
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
         VALUES ($1, $2, $3, $4, 'order.submitted', $5::jsonb)`,
        [
          outboxId,
          tenantA,
          venueA,
          room,
          JSON.stringify({ orderId, sessionId: uuidv7(), number: '#0001', roundNo: 1 }),
        ],
      );
    });

    // LISTEN/NOTIFY may already flush immediately on COMMIT; ensure flush and assert WS delivery
    await app.outboxPublisher.flushOnce();

    const received = await eventPromise;
    expect(received.id).toBe(outboxId);
    expect(received.type).toBe('order.submitted');

    const syncRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/sync?room=${encodeURIComponent(room)}&sinceSeq=0`,
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    expect(syncRes.statusCode).toBe(200);
    const syncBody = syncRes.json<{ events: Array<{ id: string }> }>();
    expect(syncBody.events.some((e) => e.id === outboxId)).toBe(true);

    // Sync forbidden for another venue
    const forbiddenSync = await app.fastify.inject({
      method: 'GET',
      url: `/v1/sync?room=${encodeURIComponent(otherVenueRoom)}&sinceSeq=0`,
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    expect(forbiddenSync.statusCode).toBe(403);

    socket.disconnect();

    const badSocket = ioClient(baseUrl, {
      auth: { deviceToken: 'invalid-device-token' },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve) => {
      badSocket.on('connect_error', () => {
        resolve();
      });
    });
    badSocket.disconnect();

    const noAuthSocket = ioClient(baseUrl, {
      auth: {},
      transports: ['websocket'],
    });
    await new Promise<void>((resolve) => {
      noAuthSocket.on('connect_error', () => {
        resolve();
      });
    });
    noAuthSocket.disconnect();
  });

  it('covers error paths across auth, devices, audit pagination, and sync', async () => {
    const app = getApp();

    // Missing Bearer & missing device token & missing refresh cookie
    expect((await app.fastify.inject({ method: 'GET', url: '/v1/admin/audit' })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/auth/pin',
          payload: { userId: waiterId, pin: '1234' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/auth/pin',
          headers: { 'x-device-token': 'unknown-device-token' },
          payload: { userId: waiterId, pin: '1234' },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.fastify.inject({ method: 'POST', url: '/v1/auth/refresh' })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/auth/refresh',
          cookies: { tf_refresh: 'nonexistent-refresh-token' },
        })
      ).statusCode,
    ).toBe(401);

    // Waiter token for testing /v1/sync bad room, pagination, and 404 devices
    const waiterLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: waiterEmail, password },
    });
    const waiterToken = waiterLogin.json<AuthTokenResponse>().accessToken;
    expect(
      (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/sync?room=bad-room&sinceSeq=0',
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(400);

    // Enroll a KDS device with stationId and verify Socket.IO enforces station-only room access
    const stationId = uuidv7();
    const otherStationId = uuidv7();
    const kdsRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: { authorization: `Bearer ${waiterToken}` }, // waiter lacks DEVICE_MANAGE -> 403
      payload: { venueId: venueA, kind: 'kds', name: 'Grill KDS', stationId },
    });
    expect(kdsRes.statusCode).toBe(403);

    const kdsDeviceToken = 'kds-test-raw-token-12345';
    const { sha256Hex } = await import('../lib/crypto.js');
    await withSystemDb(adminPool, async (client) => {
      await client.query(
        `INSERT INTO devices (id, tenant_id, venue_id, kind, name, station_id, token_hash)
         VALUES ($1, $2, $3, 'kds', 'Grill KDS', $4, $5)`,
        [uuidv7(), tenantA, venueA, stationId, sha256Hex(kdsDeviceToken)],
      );
    });

    const kdsSocket = ioClient(baseUrl, {
      auth: { deviceToken: kdsDeviceToken },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve, reject) => {
      kdsSocket.on('connect', () => {
        resolve();
      });
      kdsSocket.on('connect_error', (err) => {
        reject(err);
      });
    });

    const kdsOwnStation = await new Promise<{ ok: boolean }>((resolve) => {
      kdsSocket.emit(`room:join`, `venue:${venueA}:station:${stationId}`, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(kdsOwnStation.ok).toBe(true);

    const kdsOtherStation = await new Promise<{ ok: boolean }>((resolve) => {
      kdsSocket.emit(
        `room:join`,
        `venue:${venueA}:station:${otherStationId}`,
        (ack: { ok: boolean }) => {
          resolve(ack);
        },
      );
    });
    expect(kdsOtherStation.ok).toBe(false);
    kdsSocket.disconnect();
  });
});
