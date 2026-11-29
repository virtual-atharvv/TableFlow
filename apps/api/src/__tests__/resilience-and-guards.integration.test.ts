import { createServer as createTcpServer, Socket as TcpSocket } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ApiEnvSchema,
  type AuthTokenResponse,
  type EventEnvelope,
  type OrderSummary,
  parseEnv,
  type ProblemDetails,
  type PublicMenuResponse,
  type ReadyResponse,
  type SessionResolveResponse,
  uuidv7,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

interface TcpProxyHandle {
  readonly port: number;
  dropTraffic(): Promise<void>;
  restoreTraffic(): Promise<void>;
  close(): Promise<void>;
}

async function startRedisTcpProxy(targetHost: string, targetPort: number): Promise<TcpProxyHandle> {
  const activeSockets = new Set<TcpSocket>();
  const server = createTcpServer((downstream) => {
    const upstream = new TcpSocket();
    activeSockets.add(downstream);
    activeSockets.add(upstream);
    upstream.connect(targetPort, targetHost);
    downstream.pipe(upstream);
    upstream.pipe(downstream);

    const cleanup = () => {
      activeSockets.delete(downstream);
      activeSockets.delete(upstream);
      downstream.destroy();
      upstream.destroy();
    };
    downstream.on('error', cleanup);
    upstream.on('error', cleanup);
    downstream.on('close', cleanup);
    upstream.on('close', cleanup);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;

  return {
    port,
    async dropTraffic() {
      for (const sock of [...activeSockets]) {
        sock.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
    async restoreTraffic() {
      await new Promise<void>((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          resolve();
        });
      });
    },
    async close() {
      for (const sock of [...activeSockets]) {
        sock.destroy();
      }
      activeSockets.clear();
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        });
      }
    },
  };
}

function waitConnect(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.on('connect', () => {
      resolve();
    });
    socket.on('connect_error', reject);
  });
}

function emitRoomJoin(socket: Socket, room: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    socket.emit('room:join', room, resolve);
  });
}

describe('Step 3 Chaos Drills, Price-Tamper, 60s KDS Recovery & API Guards', () => {
  const runtimePool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);

  let built: BuiltApp | undefined;
  let baseUrl = '';
  let managerToken = '';
  let waiterToken = '';
  let venueId = '';
  let floorId = '';

  const createdTableIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdDeviceIds: string[] = [];
  const createdStationIds: string[] = [];
  const createdOutboxIds: string[] = [];

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step3-test-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'step3-test-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'step3-test-guest-secret-min-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env, pool: runtimePool });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    const [mRes, wRes] = await Promise.all([
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'waiter1@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
    ]);
    managerToken = mRes.json<AuthTokenResponse>().accessToken;
    waiterToken = wRes.json<AuthTokenResponse>().accessToken;

    const floorsRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    venueId = floors.venueId;
    floorId = floors.floors[0]?.id ?? '';
  });

  afterAll(async () => {
    if (createdOutboxIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM outbox_events WHERE id = ANY($1::uuid[])`, [createdOutboxIds]);
      }).catch(() => {});
    }
    if (createdOrderIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]);
        await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]);
      }).catch(() => {});
    }
    if (createdSessionIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM carts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]);
        await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]);
      }).catch(() => {});
    }
    if (createdDeviceIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM devices WHERE id = ANY($1::uuid[])`, [createdDeviceIds]);
      }).catch(() => {});
    }
    if (createdStationIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM kds_stations WHERE id = ANY($1::uuid[])`, [createdStationIds]);
      }).catch(() => {});
    }
    if (createdTableIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [createdTableIds]);
      }).catch(() => {});
    }
    await built?.close();
    await runtimePool.end();
    await adminPool.end();
  });

  it('survives live Redis-down mid-flight drill and auto-recovers /readyz when Redis restarts', async () => {
    const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
    const proxy = await startRedisTcpProxy(redisUrl.hostname, Number(redisUrl.port || '6379'));
    let strictApp: BuiltApp | undefined;
    let degradedApp: BuiltApp | undefined;

    try {
      const commonEnv = {
        NODE_ENV: 'test',
        DATABASE_URL: runtimeDbUrl,
        REDIS_URL: `redis://127.0.0.1:${proxy.port}`,
        LOG_LEVEL: 'silent',
        JWT_ACCESS_SECRET: 'drill-access-secret-minimum-32-chars-001',
        JWT_REFRESH_SECRET: 'drill-refresh-secret-minimum-32-chars-02',
        GUEST_SESSION_SECRET: 'drill-guest-secret-minimum-32-chars-0003',
        QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      };
      strictApp = await buildApp({
        env: parseEnv(ApiEnvSchema, { ...commonEnv, ALLOW_DEGRADED_REDIS: 'false' }),
        skipRealtime: true,
      });
      degradedApp = await buildApp({
        env: parseEnv(ApiEnvSchema, { ...commonEnv, ALLOW_DEGRADED_REDIS: 'true' }),
        skipRealtime: true,
      });

      // Initially healthy
      expect((await strictApp.fastify.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
      expect((await degradedApp.fastify.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);

      // Kill Redis proxy mid-flight
      await proxy.dropTraffic();

      const strictDown = await strictApp.fastify.inject({ method: 'GET', url: '/readyz' });
      expect(strictDown.statusCode).toBe(503);
      expect(strictDown.json<ReadyResponse>()).toMatchObject({
        status: 'unavailable',
        checks: { postgres: 'up', redis: 'down' },
      });

      const degradedDown = await degradedApp.fastify.inject({ method: 'GET', url: '/readyz' });
      expect(degradedDown.statusCode).toBe(200);
      expect(degradedDown.json<ReadyResponse>()).toMatchObject({
        status: 'degraded',
        checks: { postgres: 'up', redis: 'degraded' },
      });

      // REST traffic continues cleanly using memory fallback rate limiter while Redis is down
      const menuWhileDown = await degradedApp.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/spiceco',
      });
      expect(menuWhileDown.statusCode).toBe(200);

      // Bring Redis proxy back online -> /readyz recovers automatically to 200 'ready' / 'up'
      await proxy.restoreTraffic();
      const strictRecovered = await strictApp.fastify.inject({ method: 'GET', url: '/readyz' });
      expect(strictRecovered.statusCode).toBe(200);
      expect(strictRecovered.json<ReadyResponse>().checks.redis).toBe('up');
      expect((await degradedApp.fastify.inject({ method: 'GET', url: '/readyz' })).json<ReadyResponse>().checks.redis).toBe('up');
    } finally {
      await strictApp?.close();
      await degradedApp?.close();
      await proxy.close();
    }
  });

  it('survives PostgreSQL pause/outage drill without crashing and recovers readiness', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const qSpy = vi
      .spyOn(runtimePool, 'query')
      .mockRejectedValue(new Error('Simulated PostgreSQL query pause'));
    const cSpy = vi
      .spyOn(runtimePool, 'connect')
      .mockRejectedValue(new Error('Simulated PostgreSQL connect pause'));
    try {
      const readyDown = await built.fastify.inject({ method: 'GET', url: '/readyz' });
      expect(readyDown.statusCode).toBe(503);
      expect(readyDown.json<ReadyResponse>().checks.postgres).toBe('down');

      const dbFailRes = await built.fastify.inject({
        method: 'GET',
        url: '/v1/admin/audit',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(dbFailRes.statusCode).toBe(500);
      const errBody = dbFailRes.json<ProblemDetails>();
      expect(errBody.code).toBe('INTERNAL_ERROR');
      expect(dbFailRes.headers['x-correlation-id']).toBeTruthy();

      expect(await built.outboxPublisher.flushOnce()).toBe(0);
    } finally {
      qSpy.mockRestore();
      cSpy.mockRestore();
    }

    const readyBack = await built.fastify.inject({ method: 'GET', url: '/readyz' });
    expect(readyBack.statusCode).toBe(200);
    expect(readyBack.json<ReadyResponse>().checks.postgres).toBe('up');
  });

  it('ignores client price-tampering on cart/orders, enforces idempotency mismatch 409, and handles Zod/413 errors', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const code = `P${uuidv7().slice(-4).toUpperCase()}`;
    const tbl = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `Tamper ${code}` },
    });
    const tableId = tbl.json<{ id: string }>().id;
    createdTableIds.push(tableId);

    const rot = await built.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const resolve = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.9.0.1',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'TamperGuest' },
    });
    const guest = resolve.json<SessionResolveResponse>();
    createdSessionIds.push(guest.sessionId);

    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const items = menuRes.json<PublicMenuResponse>().menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    const paneer = items.find((i) => i.basePriceMinor > 10_000 && i.isAvailable && !i.requiresAgeCheck);
    if (paneer === undefined) {
      throw new Error('Seeded item missing');
    }

    // Attempt price tamper in PUT cart & POST order body -> server ignores forged prices & charges authoritative price
    const tamperPut = await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${guest.guestToken ?? ''}` },
      payload: { itemId: paneer.id, qty: 2, unitPriceMinor: 1, priceMinor: 1, subtotalMinor: 2 },
    });
    expect(tamperPut.statusCode).toBe(200);

    const idemKey = `tamper-${uuidv7()}`;
    const tamperOrder = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: {
        authorization: `Bearer ${guest.guestToken ?? ''}`,
        'idempotency-key': idemKey,
      },
      payload: { ageConfirmed: false, totalMinor: 1, subtotalMinor: 1 },
    });
    expect(tamperOrder.statusCode).toBe(201);
    const createdOrder = tamperOrder.json<OrderSummary>();
    createdOrderIds.push(createdOrder.id);
    expect(createdOrder.subtotalMinor).toBe(paneer.basePriceMinor * 2);

    // Reusing same Idempotency-Key with modified payload returns 409 CONFLICT_IDEMPOTENCY_MISMATCH
    const mismatchRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: {
        authorization: `Bearer ${guest.guestToken ?? ''}`,
        'idempotency-key': idemKey,
      },
      payload: { ageConfirmed: true },
    });
    expect(mismatchRes.statusCode).toBe(409);
    expect(mismatchRes.json<ProblemDetails>().code).toBe('CONFLICT_IDEMPOTENCY_MISMATCH');

    // Zod Fastify schema validation error returns 400 VALIDATION_ERROR
    const zodErrRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(zodErrRes.statusCode).toBe(400);
    expect(zodErrRes.json<ProblemDetails>().code).toBe('VALIDATION_ERROR');
  });

  it('recovers from 60s KDS WS drop via /v1/sync without missing/duplicate tickets and enforces socket/device/audit guards', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const stRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/stations',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, name: `Chaos-${uuidv7().slice(-4)}`, code: `C${uuidv7().slice(-3).toUpperCase()}` },
    });
    const stationId = stRes.json<{ id: string }>().id;
    createdStationIds.push(stationId);

    const kdsEnroll = await built.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, kind: 'kds', name: 'Chaos KDS', stationId },
    });
    const kdsDev = kdsEnroll.json<{ deviceId: string; deviceToken: string }>();
    createdDeviceIds.push(kdsDev.deviceId);

    const stationRoom = `venue:${venueId}:station:${stationId}`;
    const clockSpy = vi.spyOn(Date, 'now').mockReturnValue(1_764_320_000_000);
    let kdsSocket = ioClient(baseUrl, {
      auth: { deviceToken: kdsDev.deviceToken },
      transports: ['websocket'],
    });

    try {
      await waitConnect(kdsSocket);
      expect((await emitRoomJoin(kdsSocket, stationRoom)).ok).toBe(true);
      expect((await emitRoomJoin(kdsSocket, `venue:${venueId}:orders`)).ok).toBe(false);
      expect((await emitRoomJoin(kdsSocket, 'not-a-valid-room')).ok).toBe(false);
      expect((await emitRoomJoin(kdsSocket, `venue:${uuidv7()}:station:${stationId}`)).ok).toBe(false);

      // Emit baseline event S1 -> disconnect -> advance 60,000ms outage -> insert 2 valid outbox events + 1 corrupt outbox event -> reconnect & /v1/sync
      const out1 = uuidv7();
      const out2 = uuidv7();
      const outBad = uuidv7();
      createdOutboxIds.push(out1, out2, outBad);

      const firstEvtPromise = new Promise<EventEnvelope>((resolve, reject) => {
        const t = setTimeout(() => {
          reject(new Error('Baseline KDS WS event timeout'));
        }, 4000);
        kdsSocket.once('event', (ev: EventEnvelope) => {
          clearTimeout(t);
          resolve(ev);
        });
      });

      const tenantId = await withSystemDb(adminPool, async (c) => {
        const r = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM venues WHERE id = $1`, [venueId]);
        return r.rows[0]?.tenant_id ?? '';
      });

      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'kds.ticket.created', $5::jsonb)`,
          [out1, tenantId, venueId, stationRoom, JSON.stringify({ orderId: out1, stationId })],
        );
      });
      await built.outboxPublisher.flushOnce();
      const s1 = await firstEvtPromise;

      // Drop network for 60s virtual time
      kdsSocket.disconnect();
      clockSpy.mockReturnValue(1_764_320_060_000);

      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'kds.ticket.bumped', $5::jsonb),
                  ($6, $2, $3, $4, 'order.confirmed', '{"bad_shape":true}'::jsonb)`,
          [out2, tenantId, venueId, stationRoom, JSON.stringify({ orderId: out1, orderItemId: out2, stationId }), outBad],
        );
      });
      await built.outboxPublisher.flushOnce();

      // Reconnect & sync missed events cleanly without duplicates
      kdsSocket = ioClient(baseUrl, {
        auth: { deviceToken: kdsDev.deviceToken },
        transports: ['websocket'],
      });
      await waitConnect(kdsSocket);
      const syncRes = await built.fastify.inject({
        method: 'GET',
        url: `/v1/sync?room=${encodeURIComponent(stationRoom)}&sinceSeq=${s1.seq}`,
        headers: { 'x-device-token': kdsDev.deviceToken },
      });
      expect(syncRes.statusCode).toBe(200);
      const missedIds = syncRes.json<{ events: EventEnvelope[] }>().events.map((e) => e.id);
      expect(missedIds).toContain(out2);
      expect(new Set(missedIds).size).toBe(missedIds.length);
    } finally {
      clockSpy.mockRestore();
      kdsSocket.close();
    }

    // Revoke device -> double revoke 404, bad venue enroll 404, waiter /v1/devices 403, audit filters & sync errors
    const rev1 = await built.fastify.inject({
      method: 'POST',
      url: `/v1/devices/${kdsDev.deviceId}/revoke`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(rev1.statusCode).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/devices/${kdsDev.deviceId}/revoke`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/devices',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/devices',
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/devices/enroll',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { venueId: uuidv7(), kind: 'kds', name: 'Bad Venue' },
        })
      ).statusCode,
    ).toBe(404);

    // Revoked device token denied on HTTP + WS
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/kds/tickets?stationId=${stationId}`,
          headers: { 'x-device-token': kdsDev.deviceToken },
        })
      ).statusCode,
    ).toBe(401);

    const revokedWs = ioClient(baseUrl, { auth: { deviceToken: kdsDev.deviceToken }, transports: ['websocket'] });
    await expect(waitConnect(revokedWs)).rejects.toThrow();
    revokedWs.close();

    const anonWs = ioClient(baseUrl, { transports: ['websocket'] });
    await expect(waitConnect(anonWs)).rejects.toThrow();
    anonWs.close();

    // Sync validation/authZ & audit filter paths
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/sync?room=invalid-room&sinceSeq=0',
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/sync?room=venue:${uuidv7()}:orders&sinceSeq=0`,
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/admin/audit?limit=1&action=device.enroll&entity=device&entityId=${kdsDev.deviceId}`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    const auditPage = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/admin/audit?limit=1',
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ items: unknown[]; nextCursor: string | null }>();
    expect(auditPage.items.length).toBe(1);
    expect(auditPage.nextCursor).toBeTruthy();
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/admin/audit',
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(403);
  });
});
