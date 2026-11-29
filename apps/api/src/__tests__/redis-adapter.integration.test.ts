import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type EventEnvelope,
  type ProblemDetails,
  type ReadyResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${event}" after ${timeoutMs}ms`));
    }, timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('Redis Pub/Sub, Socket.IO Redis Adapter & Cross-Instance Rate Limit (real Redis)', () => {
  const adminPool = createPgPool(adminDbUrl);
  let app1: BuiltApp | undefined;
  let app2: BuiltApp | undefined;
  let strictDownApp: BuiltApp | undefined;
  let baseUrl1 = '';
  let baseUrl2 = '';
  const createdRateKeys: string[] = [];
  const createdOutboxIds: string[] = [];

  beforeAll(async () => {
    const baseEnv = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
      ALLOW_DEGRADED_REDIS: 'false',
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'redis-adapter-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'redis-adapter-refresh-secret-min-32-chars-2',
      GUEST_SESSION_SECRET: 'redis-adapter-guest-secret-min-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });

    app1 = await buildApp({ env: baseEnv });
    // Disable app2's outbox poller so any outbox event reaching a client on app2
    // MUST cross instances through Redis pub/sub rather than local DB polling.
    app2 = await buildApp({ env: baseEnv, skipRealtime: true });

    await resetTestRateLimits(app1);

    baseUrl1 = await app1.fastify.listen({ port: 0, host: '127.0.0.1' });
    baseUrl2 = await app2.fastify.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    const client = app1?.redis.getClient() ?? app2?.redis.getClient() ?? null;
    if (client !== null && createdRateKeys.length > 0) {
      await client.del(...createdRateKeys).catch(() => {});
    }
    if (createdOutboxIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM outbox_events WHERE id = ANY($1::uuid[])`, [createdOutboxIds]);
      }).catch(() => {});
    }
    await strictDownApp?.close();
    await app1?.close();
    await app2?.close();
    await adminPool.end();
  });

  it('reports /readyz up when ALLOW_DEGRADED_REDIS=false and 503 when Redis is unreachable', async () => {
    if (app1 === undefined || app2 === undefined) {
      throw new Error('Apps not initialized');
    }

    const r1 = await app1.fastify.inject({ method: 'GET', url: '/readyz' });
    expect(r1.statusCode).toBe(200);
    expect(r1.json<ReadyResponse>().status).toBe('ready');
    expect(r1.json<ReadyResponse>().checks.redis).toBe('up');

    const r2 = await app2.fastify.inject({ method: 'GET', url: '/readyz' });
    expect(r2.statusCode).toBe(200);
    expect(r2.json<ReadyResponse>().checks.redis).toBe('up');

    const downEnv = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      REDIS_URL: 'redis://127.0.0.1:63999',
      ALLOW_DEGRADED_REDIS: 'false',
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'redis-adapter-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'redis-adapter-refresh-secret-min-32-chars-2',
      GUEST_SESSION_SECRET: 'redis-adapter-guest-secret-min-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    strictDownApp = await buildApp({ env: downEnv, skipRealtime: true });
    const rDown = await strictDownApp.fastify.inject({ method: 'GET', url: '/readyz' });
    expect(rDown.statusCode).toBe(503);
    expect(rDown.json<ReadyResponse>().status).toBe('unavailable');
    expect(rDown.json<ReadyResponse>().checks.redis).toBe('down');
  });

  it('delivers Socket.IO events and DB outbox broadcasts from app1 to client on app2 via Redis adapter', async () => {
    if (app1 === undefined || app2 === undefined) {
      throw new Error('Apps not initialized');
    }

    const loginRes = await app1.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    expect(loginRes.statusCode).toBe(200);
    const token = loginRes.json<AuthTokenResponse>().accessToken;

    const settingsRes = await app1.fastify.inject({
      method: 'GET',
      url: '/v1/admin/settings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(settingsRes.statusCode).toBe(200);
    const { venueId } = settingsRes.json<{ venueId: string }>();

    // Also get tenantId cleanly from DB for real outbox publish proof
    const tenantId = await withSystemDb(adminPool, async (c) => {
      const r = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM venues WHERE id = $1`, [
        venueId,
      ]);
      return r.rows[0]?.tenant_id ?? '';
    });

    const room = `venue:${venueId}:orders`;
    const clientOnApp1 = ioClient(baseUrl1, { auth: { token }, transports: ['websocket'] });
    const clientOnApp2 = ioClient(baseUrl2, { auth: { token }, transports: ['websocket'] });

    try {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          clientOnApp1.on('connect', () => {
            resolve();
          });
          clientOnApp1.on('connect_error', reject);
        }),
        new Promise<void>((resolve, reject) => {
          clientOnApp2.on('connect', () => {
            resolve();
          });
          clientOnApp2.on('connect_error', reject);
        }),
      ]);

      const join1 = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        clientOnApp1.emit('room:join', room, resolve);
      });
      const join2 = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        clientOnApp2.emit('room:join', room, resolve);
      });
      expect(join1.ok).toBe(true);
      expect(join2.ok).toBe(true);

      // Direct emit on instance 1 -> received by client on instance 2 over Redis pub/sub
      const directPromise = waitForEvent<{ probe: string }>(clientOnApp2, 'adapter:probe');
      app1.io.to(room).emit('adapter:probe', { probe: 'cross-instance-ok' });
      const directPayload = await directPromise;
      expect(directPayload.probe).toBe('cross-instance-ok');

      // Real DB outbox event processed by app1.outboxPublisher -> received by client on app2
      const outboxId = uuidv7();
      createdOutboxIds.push(outboxId);
      const outboxPromise = new Promise<EventEnvelope>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for cross-instance outbox event'));
        }, 5000);
        const handler = (env: EventEnvelope) => {
          if (env.id === outboxId) {
            clientOnApp2.off('event', handler);
            clearTimeout(timer);
            resolve(env);
          }
        };
        clientOnApp2.on('event', handler);
      });

      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'order.confirmed', $5::jsonb)`,
          [
            outboxId,
            tenantId,
            venueId,
            room,
            JSON.stringify({ orderId: outboxId, confirmedByUserId: null }),
          ],
        );
      });

      await app1.outboxPublisher.flushOnce();
      const outboxReceived = await outboxPromise;
      expect(outboxReceived.type).toBe('order.confirmed');
      expect((outboxReceived.payload as { orderId?: string }).orderId).toBe(outboxId);
      expect(outboxReceived.seq).toBeGreaterThan(0);

      // Direct Redis pub/sub verification on live Redis instance
      const pub = app1.redis.getClient();
      expect(pub).not.toBeNull();
      if (pub === null) {
        throw new Error('Expected live Redis client on app1');
      }
      const sub = pub.duplicate({ lazyConnect: true, enableOfflineQueue: true });
      await sub.connect();
      try {
        const channel = `tf:probe:${uuidv7()}`;
        const msgPromise = new Promise<string>((resolve, reject) => {
          const t = setTimeout(() => {
            reject(new Error('Redis pub/sub timeout'));
          }, 3000);
          sub.on('message', (ch, msg) => {
            if (ch === channel) {
              clearTimeout(t);
              resolve(msg);
            }
          });
        });
        await sub.subscribe(channel);
        const deliveredSubscribers = await pub.publish(channel, 'pong-pubsub');
        expect(deliveredSubscribers).toBe(1);
        expect(await msgPromise).toBe('pong-pubsub');
      } finally {
        await sub.quit().catch(() => {
          sub.disconnect();
        });
      }
    } finally {
      clientOnApp1.close();
      clientOnApp2.close();
    }
  });

  it('shares Redis rate-limit buckets across app1 and app2 and returns 429 with Retry-After', async () => {
    if (app1 === undefined || app2 === undefined) {
      throw new Error('Apps not initialized');
    }

    const email = `cross-${uuidv7().slice(-8)}@test.local`;
    const redisKey = `rl:login:127.0.0.1:${email}`;
    createdRateKeys.push(redisKey);

    // 3 requests to instance 1 + 2 requests to instance 2 = 5/5 allowed
    for (let i = 0; i < 3; i += 1) {
      const res = await app1.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email, password: 'WrongPassword123!' },
      });
      expect(res.statusCode).toBe(401);
    }
    for (let i = 0; i < 2; i += 1) {
      const res = await app2.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email, password: 'WrongPassword123!' },
      });
      expect(res.statusCode).toBe(401);
    }

    const redisClient = app1.redis.getClient();
    expect(redisClient).not.toBeNull();
    const rawCount = await redisClient?.get(redisKey);
    const ttl = await redisClient?.ttl(redisKey);
    expect(rawCount).toBe('5');
    expect(ttl).toBeGreaterThan(0);

    // 6th request hitting instance 2 sees shared counter and gets rejected with 429
    const blocked = await app2.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, password: 'WrongPassword123!' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json<ProblemDetails>().code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});
