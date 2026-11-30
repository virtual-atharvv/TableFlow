import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type EventEnvelope,
  type FloorLiveTable,
  type ServiceRequestView,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { escalateOverdueServiceRequests } from '../routes/service-requests.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P6 Service Requests, Coalescing, SLA Escalation & Live Floor Map (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';
  let waiterToken = '';
  let managerToken = '';

  const getApp = (): BuiltApp => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    return built;
  };

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'p6-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p6-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p6-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    const [mLogin, wLogin] = await Promise.all([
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
    managerToken = mLogin.json<AuthTokenResponse>().accessToken;
    waiterToken = wLogin.json<AuthTokenResponse>().accessToken;
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('supports call waiter coalescing, 30s cooldown, SLA escalation, live floor map, ack & resolve', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{
      venueId: string;
      floors: Array<{ id: string }>;
      sections: Array<{ id: string }>;
    }>();
    const venueId = floors.venueId;
    const floorId = floors.floors[0]?.id ?? '';
    const sectionId = floors.sections[0]?.id;

    const code = `F6${uuidv7().slice(-3).toUpperCase()}`;
    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        venueId,
        floorId,
        code,
        label: `Help ${code}`,
        ...(sectionId !== undefined ? { sectionId } : {}),
      },
    });
    const tableId = tblRes.json<{ id: string }>().id;
    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const floorSocket = ioClient(baseUrl, {
      auth: { token: waiterToken },
      transports: ['websocket'],
    });
    let sessionId = '';

    try {
      await new Promise<void>((resolve, reject) => {
        floorSocket.on('connect', () => {
          floorSocket.emit('room:join', `venue:${venueId}:floor`, (ack: { ok: boolean }) => {
            if (ack.ok) {
              resolve();
            } else {
              reject(new Error('Failed to join floor room'));
            }
          });
        });
        floorSocket.on('connect_error', reject);
      });
      const floorEvents: EventEnvelope[] = [];
      floorSocket.on('event', (ev: EventEnvelope) => {
        floorEvents.push(ev);
      });

      const scan = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.6.0.1',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'HelpGuest' },
      });
      const gBody = scan.json<{ sessionId: string; guestToken: string }>();
      sessionId = gBody.sessionId;

      // 1. Create request -> 201 + table becomes needs_help
      const req1 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/service-requests',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { type: 'water', note: 'Still water please' },
      });
      expect(req1.statusCode).toBe(201);
      const r1 = req1.json<ServiceRequestView & { coalesced: boolean }>();
      expect(r1.coalesced).toBe(false);
      expect(r1.status).toBe('open');

      // 2. Duplicate same type coalesces -> 200 { coalesced: true }
      const reqDup = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/service-requests',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { type: 'water' },
      });
      expect(reqDup.statusCode).toBe(200);
      expect(reqDup.json<{ coalesced: boolean; id: string }>().coalesced).toBe(true);
      expect(reqDup.json<{ id: string }>().id).toBe(r1.id);

      // 3. Different type within 30s cooldown -> 429 + Retry-After
      const reqCooldown = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/service-requests',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { type: 'cutlery' },
      });
      expect(reqCooldown.statusCode).toBe(429);
      expect(reqCooldown.headers['retry-after']).toBeDefined();

      // 4. Simulate 5-minute overdue request -> SLA escalator marks 'escalated' & emits event
      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `UPDATE service_requests SET created_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
          [r1.id],
        );
      });
      const escalatedCount = await escalateOverdueServiceRequests(adminPool, 180);
      expect(escalatedCount).toBeGreaterThanOrEqual(1);

      // 5. Live floor map + list endpoint expose escalated request & needs_help state
      const liveFloor = await app.fastify.inject({
        method: 'GET',
        url: '/v1/floor/live',
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(liveFloor.statusCode).toBe(200);
      const liveBody = liveFloor.json<{ tables: FloorLiveTable[]; requests: ServiceRequestView[] }>();
      const liveTbl = liveBody.tables.find((t) => t.id === tableId);
      expect(liveTbl?.status).toBe('needs_help');
      expect(liveTbl?.openRequestsCount).toBe(1);
      expect(liveTbl?.hasEscalatedRequest).toBe(true);

      const listReq = await app.fastify.inject({
        method: 'GET',
        url: `/v1/service-requests?status=escalated${sectionId !== undefined ? `&sectionId=${sectionId}` : ''}`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(listReq.statusCode).toBe(200);
      expect(listReq.json<{ requests: ServiceRequestView[] }>().requests.some((x) => x.id === r1.id)).toBe(true);

      // 6. Staff ack -> resolve restores table back to 'occupied' cleanly
      const ackRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${r1.id}/ack`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(ackRes.statusCode).toBe(200);
      expect(ackRes.json<{ status: string }>().status).toBe('acknowledged');

      const resRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${r1.id}/resolve`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(resRes.statusCode).toBe(200);
      expect(resRes.json<{ status: string }>().status).toBe('resolved');

      // Double-resolve / ack on resolved -> 409, unknown -> 404
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/service-requests/${r1.id}/ack`,
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/service-requests/${r1.id}/resolve`,
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/service-requests/019372a1-0000-7000-8000-000000000999/ack',
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(404);

      const postResolveFloor = await app.fastify.inject({
        method: 'GET',
        url: `/v1/floor/live?venueId=${venueId}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(
        postResolveFloor.json<{ tables: FloorLiveTable[] }>().tables.find((t) => t.id === tableId)?.status,
      ).toBe('occupied');

      // Cover un-filtered list, unknown resolve 404, paying-session restore, and 0 overdue escalation
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/service-requests',
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/service-requests/019372a1-0000-7000-8000-000000000999/resolve',
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(404);

      const req2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/service-requests',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { type: 'bill_help' },
      });
      expect(req2.statusCode).toBe(201);
      const r2Id = req2.json<{ id: string }>().id;

      await withSystemDb(adminPool, async (c) => {
        await c.query(`UPDATE table_sessions SET status = 'paying' WHERE id = $1`, [sessionId]);
      });
      const res2 = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${r2Id}/resolve`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(res2.statusCode).toBe(200);
      expect(await escalateOverdueServiceRequests(adminPool, 999999)).toBe(0);

      const payingFloor = await app.fastify.inject({
        method: 'GET',
        url: '/v1/floor/live',
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(
        payingFloor.json<{ tables: FloorLiveTable[] }>().tables.find((t) => t.id === tableId)?.status,
      ).toBe('paying');

      await getApp().outboxPublisher.flushOnce();
      await new Promise((r) => setTimeout(r, 80));
      const evTypes = floorEvents.map((e) => e.type);
      expect(evTypes).toContain('service_request.created');
      expect(evTypes).toContain('service_request.escalated');
      expect(evTypes).toContain('service_request.acknowledged');
      expect(evTypes).toContain('service_request.resolved');
    } finally {
      floorSocket.disconnect();
      await withSystemDb(adminPool, async (c) => {
        if (sessionId.length > 0) {
          await c.query(`DELETE FROM service_requests WHERE session_id = $1`, [sessionId]);
          await c.query(`DELETE FROM table_sessions WHERE id = $1`, [sessionId]);
        }
        await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });

  it('enforces waiter section visibility and authorization while keeping unassigned tables and manager view open', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{
      venueId: string;
      floors: Array<{ id: string }>;
      sections: Array<{ id: string }>;
    }>();
    const venueId = floors.venueId;
    const floorId = floors.floors[0]?.id ?? '';
    const sectionA = floors.sections[0]?.id ?? '';
    const sectionB = floors.sections[1]?.id ?? '';
    expect(sectionA).toBeTruthy();
    expect(sectionB).toBeTruthy();

    const codeA = `SA${uuidv7().slice(-3).toUpperCase()}`;
    const codeB = `SB${uuidv7().slice(-3).toUpperCase()}`;
    const codeU = `SU${uuidv7().slice(-3).toUpperCase()}`;
    const [tARes, tBRes, tURes] = await Promise.all([
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: codeA, label: `SecA ${codeA}`, sectionId: sectionA },
      }),
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: codeB, label: `SecB ${codeB}`, sectionId: sectionB },
      }),
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: codeU, label: `Unassigned ${codeU}` },
      }),
    ]);
    const tAId = tARes.json<{ id: string }>().id;
    const tBId = tBRes.json<{ id: string }>().id;
    const tUId = tURes.json<{ id: string }>().id;

    const rotB = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tBId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sigB = new URL(rotB.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';
    const scanB = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.6.1.2',
      payload: { venueSlug: 'spiceco', tableCode: codeB, k: sigB, displayName: 'SecBGuest' },
    });
    const gB = scanB.json<{ sessionId: string; guestToken: string }>();

    const srB = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/service-requests',
      headers: { authorization: `Bearer ${gB.guestToken}` },
      payload: { type: 'call_waiter', note: 'Section B help' },
    });
    expect(srB.statusCode).toBe(201);
    const srBId = srB.json<{ id: string }>().id;

    let waiterUserId = '';
    try {
      waiterUserId = await withSystemDb(adminPool, async (c) => {
        const uRes = await c.query<{ id: string }>(
          `SELECT id FROM users WHERE email = 'waiter1@spiceco.local' LIMIT 1`,
        );
        const uid = uRes.rows[0]?.id ?? '';
        await c.query(`UPDATE memberships SET section_ids = ARRAY[$2]::uuid[] WHERE user_id = $1`, [
          uid,
          sectionA,
        ]);
        return uid;
      });

      const waiterFloor = await app.fastify.inject({
        method: 'GET',
        url: '/v1/floor/live',
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(waiterFloor.statusCode).toBe(200);
      const waiterBody = waiterFloor.json<{ tables: FloorLiveTable[]; requests: ServiceRequestView[] }>();
      expect(waiterBody.tables.some((t) => t.id === tAId)).toBe(true);
      expect(waiterBody.tables.some((t) => t.id === tUId)).toBe(true);
      expect(waiterBody.tables.some((t) => t.id === tBId)).toBe(false);
      expect(waiterBody.requests.some((r) => r.id === srBId)).toBe(false);

      const waiterListB = await app.fastify.inject({
        method: 'GET',
        url: `/v1/service-requests?sectionId=${sectionB}`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(waiterListB.statusCode).toBe(403);

      const waiterAckB = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${srBId}/ack`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(waiterAckB.statusCode).toBe(403);

      const waiterResolveB = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${srBId}/resolve`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(waiterResolveB.statusCode).toBe(403);

      // Manager sees all sections and can resolve Section B request
      const mgrFloor = await app.fastify.inject({
        method: 'GET',
        url: '/v1/floor/live',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(mgrFloor.statusCode).toBe(200);
      expect(mgrFloor.json<{ tables: FloorLiveTable[] }>().tables.some((t) => t.id === tBId)).toBe(true);

      const mgrResolveB = await app.fastify.inject({
        method: 'POST',
        url: `/v1/service-requests/${srBId}/resolve`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(mgrResolveB.statusCode).toBe(200);
    } finally {
      await withSystemDb(adminPool, async (c) => {
        if (waiterUserId.length > 0) {
          await c.query(`UPDATE memberships SET section_ids = ARRAY[]::uuid[] WHERE user_id = $1`, [
            waiterUserId,
          ]);
        }
        await c.query(`DELETE FROM service_requests WHERE session_id = $1`, [gB.sessionId]);
        await c.query(`DELETE FROM table_sessions WHERE id = $1`, [gB.sessionId]);
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [[tAId, tBId, tUId]]);
      });
    }
  });

  it('delivers call-waiter service_request.created events to staff floor map in < 1 s p95 across 20 samples', async () => {
    const app = getApp();
    const floors = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ venueId: string; floors: Array<{ id: string }> }>();
    const venueId = floors.venueId;
    const floorId = floors.floors[0]?.id ?? '';
    const code = `WL${uuidv7().slice(-3).toUpperCase()}`;
    const tableId = (
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code, label: `Latency ${code}` },
      })
    ).json<{ id: string }>().id;
    const sig = new URL(
      (
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/admin/tables/${tableId}/qr/rotate`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).json<{ qrUrl: string }>().qrUrl,
    ).searchParams.get('k') ?? '';
    const g = (
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.6.0.9',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'LatencyGuest' },
      })
    ).json<{ sessionId: string; guestToken: string }>();

    const floorSocket = ioClient(baseUrl, {
      auth: { token: waiterToken },
      transports: ['websocket'],
      forceNew: true,
    });
    const latenciesMs: number[] = [];

    try {
      await new Promise<void>((resolve, reject) => {
        floorSocket.on('connect', () => {
          floorSocket.emit(
            'room:join',
            `venue:${venueId}:floor`,
            (ack: { ok: boolean; error?: string }) => {
              if (ack.ok) resolve();
              else reject(new Error(ack.error ?? 'floor join failed'));
            },
          );
        });
        floorSocket.on('connect_error', reject);
      });

      const types = ['water', 'cutlery', 'napkins', 'bill_help', 'allergen_help', 'manager', 'call_waiter'] as const;
      for (let i = 0; i < 20; i += 1) {
        const reqType = types[i % types.length] ?? 'water';
        let srId = '';
        const t0 = performance.now();
        const recvPromise = new Promise<number>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error(`Timeout waiting for floor WS pulse #${i}`));
          }, 3000);
          const handler = (ev: EventEnvelope) => {
            if (ev.type === 'service_request.created') {
              const elapsed = performance.now() - t0;
              clearTimeout(timer);
              floorSocket.off('event', handler);
              resolve(elapsed);
            }
          };
          floorSocket.on('event', handler);
        });

        const reqRes = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/service-requests',
          headers: { authorization: `Bearer ${g.guestToken}` },
          payload: { type: reqType, note: `Pulse test ${i}` },
        });
        expect(reqRes.statusCode).toBe(201);
        srId = reqRes.json<{ id: string }>().id;
        latenciesMs.push(await recvPromise);

        await app.fastify.inject({
          method: 'POST',
          url: `/v1/service-requests/${srId}/resolve`,
          headers: { authorization: `Bearer ${waiterToken}` },
        });
      }

      const sorted = [...latenciesMs].sort((a, b) => a - b);
      const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] ?? 0;
      expect(p95).toBeLessThan(1000);
    } finally {
      floorSocket.disconnect();
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM service_requests WHERE session_id = $1`, [g.sessionId]);
        await c.query(`DELETE FROM table_sessions WHERE id = $1`, [g.sessionId]);
        await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });
});
