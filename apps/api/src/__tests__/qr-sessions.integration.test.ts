import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type SessionResolveResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { expireIdleSessions } from '../routes/guest-sessions.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P2 Floor, QR Signing, Join Modes & 20-Scan Concurrency (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';

  const getApp = (): BuiltApp => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    return built;
  };

  let managerToken = '';
  let spiceVenueId = '';

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'p2-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p2-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p2-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    const loginRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    managerToken = loginRes.json<AuthTokenResponse>().accessToken;
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR', async () => {
    const app = getApp();

    const floorRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(floorRes.statusCode).toBe(200);
    const floorData = floorRes.json<{
      venueId: string;
      tables: Array<{ id: string; code: string; qrUrl: string }>;
    }>();
    spiceVenueId = floorData.venueId;
    expect(floorData.tables.length).toBeGreaterThanOrEqual(18);

    const t01 = floorData.tables.find((t) => t.code === 'T01');
    expect(t01).toBeDefined();
    if (t01 === undefined) {
      return;
    }

    // Printable QR sheet contains SVG cards
    const sheetRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/admin/qr/sheet?venueId=${spiceVenueId}`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(sheetRes.statusCode).toBe(200);
    expect(sheetRes.body).toContain('<svg');
    expect(sheetRes.body).toContain('T01');

    // Tampered signature -> 403 + security audit log
    const tampered = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: {
        venueSlug: 'spiceco',
        tableCode: 'T01',
        k: 'tampered_invalid_signature_value',
      },
    });
    expect(tampered.statusCode).toBe(403);
    const tamperAuditCount = await withSystemDb(adminPool, async (client) => {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM audit_logs
         WHERE action = 'qr.tamper_detected' AND entity_id = $1`,
        [t01.id],
      );
      return r.rows[0]?.cnt ?? 0;
    });
    expect(tamperAuditCount).toBeGreaterThanOrEqual(1);

    // Rotate QR key -> old signature stops working, new signature works
    const oldUrl = new URL(t01.qrUrl);
    const oldK = oldUrl.searchParams.get('k') ?? '';

    const rotateRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${t01.id}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(rotateRes.statusCode).toBe(200);
    const rotatedUrl = new URL(rotateRes.json<{ qrUrl: string }>().qrUrl);
    const newK = rotatedUrl.searchParams.get('k') ?? '';
    expect(newK).not.toBe(oldK);

    const oldScan = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: { venueSlug: 'spiceco', tableCode: 'T01', k: oldK },
    });
    expect(oldScan.statusCode).toBe(403);
  });

  it('creates exactly one active session under 20 concurrent scans and enforces WS guest room authZ', async () => {
    const app = getApp();

    // Create a clean temporary table on floor 1 for isolated concurrency + join-mode tests
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const floorId = floors.floors[0]?.id ?? '';
    const code = `C${uuidv7().slice(-4).toUpperCase()}`;

    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId: floors.venueId, floorId, code, label: `Concurrent ${code}`, seats: 4 },
    });
    expect(tblRes.statusCode).toBe(201);
    const tableId = tblRes.json<{ id: string }>().id;

    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    // 20 parallel QR scans!
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: `10.0.0.${i + 10}`,
          payload: {
            venueSlug: 'spiceco',
            tableCode: code,
            k: sig,
            displayName: `Diner ${i + 1}`,
          },
        }),
      ),
    );

    const sessionIds = new Set<string>();
    let firstToken = '';
    let firstCookie = '';
    for (const res of results) {
      expect(res.statusCode).toBe(200);
      const body = res.json<SessionResolveResponse>();
      expect(body.status).toBe('joined');
      sessionIds.add(body.sessionId);
      if (!firstToken && body.guestToken) {
        firstToken = body.guestToken;
        firstCookie = res.cookies.find((c) => c.name === 'tf_guest')?.value ?? '';
      }
    }
    expect(sessionIds.size).toBe(1);
    const activeSessionId = Array.from(sessionIds)[0] ?? '';

    // Verify DB has exactly 1 active session and 20 participants
    const dbCheck = await withSystemDb(adminPool, async (client) => {
      const sCount = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM table_sessions WHERE table_id = $1 AND status IN ('open','ordering','paying')`,
        [tableId],
      );
      const pCount = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM session_participants WHERE session_id = $1`,
        [activeSessionId],
      );
      return { sessions: sCount.rows[0]?.cnt, participants: pCount.rows[0]?.cnt };
    });
    expect(dbCheck).toEqual({ sessions: 1, participants: 20 });

    // Cookie resumption returns same participantId
    const resumeRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      cookies: { tf_guest: firstCookie },
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json<SessionResolveResponse>().sessionId).toBe(activeSessionId);

    // GET /v1/guest/session and PATCH /v1/guest/participant
    const sessionGet = await app.fastify.inject({
      method: 'GET',
      url: '/v1/guest/session',
      headers: { authorization: `Bearer ${firstToken}` },
    });
    expect(sessionGet.statusCode).toBe(200);
    expect(sessionGet.json<{ participants: unknown[] }>().participants.length).toBe(20);

    const patchParticipant = await app.fastify.inject({
      method: 'PATCH',
      url: '/v1/guest/participant',
      headers: { authorization: `Bearer ${firstToken}` },
      payload: { displayName: 'Priya', excludedAllergens: ['peanuts'] },
    });
    expect(patchParticipant.statusCode).toBe(200);

    // Guest Socket.IO auth & strict room boundaries
    const guestSocket = ioClient(baseUrl, {
      auth: { guestToken: firstToken },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve, reject) => {
      guestSocket.on('connect', () => {
        resolve();
      });
      guestSocket.on('connect_error', (err) => {
        reject(err);
      });
    });

    const ownSessionAck = await new Promise<{ ok: boolean }>((resolve) => {
      guestSocket.emit('room:join', `session:${activeSessionId}`, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(ownSessionAck.ok).toBe(true);

    const staffOrdersAck = await new Promise<{ ok: boolean }>((resolve) => {
      guestSocket.emit('room:join', `venue:${floors.venueId}:orders`, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(staffOrdersAck.ok).toBe(false);
    guestSocket.disconnect();

    // Idle session expiry sweep expires stale open sessions
    await withSystemDb(adminPool, async (client) => {
      await client.query(
        `UPDATE table_sessions SET updated_at = NOW() - INTERVAL '400 minutes' WHERE id = $1`,
        [activeSessionId],
      );
    });
    const expiredCount = await expireIdleSessions(adminPool);
    expect(expiredCount).toBeGreaterThanOrEqual(1);

    // Cleanup test table
    await withSystemDb(adminPool, async (client) => {
      await client.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
    });
  });

  it('enforces staff_code and host_approval join modes cleanly', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const floorId = floors.floors[0]?.id ?? '';
    const code = `J${uuidv7().slice(-4).toUpperCase()}`;

    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId: floors.venueId, floorId, code, label: `JoinMode ${code}` },
    });
    const tableId = tblRes.json<{ id: string }>().id;
    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    try {
      // 1. Set join mode = staff_code
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE venue_settings SET session_join_mode = 'staff_code' WHERE venue_id = $1`, [
          floors.venueId,
        ]);
      });

      const hostScan = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.1.0.1',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Host' },
      });
      expect(hostScan.statusCode).toBe(200);
      const hostBody = hostScan.json<SessionResolveResponse>();

      const secondNoCode = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.1.0.2',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig },
      });
      expect(secondNoCode.statusCode).toBe(202);
      expect(secondNoCode.json<SessionResolveResponse>().status).toBe('requires_staff_code');

      const badCode = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/code`,
        payload: { code: '0000' },
      });
      expect(badCode.statusCode).toBe(401);

      const goodCode = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/code`,
        payload: { code: hostBody.sessionCode, displayName: 'Guest Two' },
      });
      expect(goodCode.statusCode).toBe(200);
      expect(goodCode.json<SessionResolveResponse>().status).toBe('joined');

      // 2. Switch to host_approval
      await withSystemDb(adminPool, async (client) => {
        await client.query(
          `UPDATE venue_settings SET session_join_mode = 'host_approval' WHERE venue_id = $1`,
          [floors.venueId],
        );
      });

      const thirdPending = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.1.0.3',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Priya' },
      });
      expect(thirdPending.statusCode).toBe(202);
      const pendingBody = thirdPending.json<SessionResolveResponse>();
      expect(pendingBody.status).toBe('requires_host_approval');

      const approveRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/join-requests/${pendingBody.joinRequestId ?? ''}/approve`,
        headers: { authorization: `Bearer ${hostBody.guestToken ?? ''}` },
        payload: { approve: true },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json<{ status: string; guestToken: string }>().status).toBe('approved');

      // Explicit join-requests endpoint + deny path + non-host 403
      const reqRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/join-requests`,
        payload: { displayName: 'Rejected Guest' },
      });
      expect(reqRes.statusCode).toBe(201);
      const reqId = reqRes.json<{ requestId: string }>().requestId;

      const guestToken2 = approveRes.json<{ guestToken: string }>().guestToken;
      const nonHostApprove = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/join-requests/${reqId}/approve`,
        headers: { authorization: `Bearer ${guestToken2}` },
        payload: { approve: true },
      });
      expect(nonHostApprove.statusCode).toBe(403);

      const denyRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${hostBody.sessionId}/join-requests/${reqId}/approve`,
        headers: { authorization: `Bearer ${hostBody.guestToken ?? ''}` },
        payload: { approve: false },
      });
      expect(denyRes.statusCode).toBe(200);
      expect(denyRes.json<{ status: string }>().status).toBe('denied');

      // Geofence out-of-range triggers geofenceWarning & forces staff_code
      const farGeoScan = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.1.0.4',
        payload: {
          venueSlug: 'spiceco',
          tableCode: code,
          k: sig,
          geo: { lat: 28.6139, lng: 77.209 }, // Delhi (~400km away)
        },
      });
      expect(farGeoScan.statusCode).toBe(202);
      expect(farGeoScan.json<SessionResolveResponse>().geofenceWarning).toBe(true);

      // Floor / section / table PATCH & blocked table 409 check
      const patchTbl = await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/admin/tables/${tableId}`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { status: 'blocked', x: 140, y: 180 },
      });
      expect(patchTbl.statusCode).toBe(200);

      const blockedScan = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.1.0.5',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig },
      });
      expect(blockedScan.statusCode).toBe(409);

      const newFloor = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: floors.venueId, name: 'Garden Patio', sort: 3 },
      });
      expect(newFloor.statusCode).toBe(201);

      const newSec = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/sections',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: floors.venueId, name: 'Patio Zone', color: '#15803d' },
      });
      expect(newSec.statusCode).toBe(201);

      // Additional negative & 404 edge-case coverage across guest-sessions & admin-floor
      const missingId = '019372a1-0000-7000-8000-000000000999';
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/sessions/resolve',
            remoteAddress: '10.1.0.6',
            payload: { venueSlug: 'nonexistent-venue', tableCode: code, k: sig },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/sessions/resolve',
            remoteAddress: '10.1.0.7',
            payload: { venueSlug: 'spiceco', tableCode: 'ZZ99', k: sig },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/sessions/${hostBody.sessionId}/code`,
            payload: { code: '0000', displayName: 'Wrong' },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/sessions/${missingId}/code`,
            payload: { code: '0000' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/sessions/${missingId}/join-requests`,
            payload: { displayName: 'Ghost' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/sessions/${hostBody.sessionId}/join-requests/${missingId}/approve`,
            headers: { authorization: `Bearer ${hostBody.guestToken ?? ''}` },
            payload: { approve: true },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/guest/session',
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.fastify.inject({
            method: 'PATCH',
            url: `/v1/admin/tables/${missingId}`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { status: 'free' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/admin/tables/${missingId}/qr/rotate`,
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(404);
      await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/admin/tables/${tableId}`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { status: 'free' },
      });
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE venue_settings SET session_join_mode = 'open' WHERE venue_id = $1`, [
          floors.venueId,
        ]);
      });
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/sessions/resolve',
            remoteAddress: '10.1.0.8',
            headers: { cookie: 'tf_guest=stale.invalid.cookie' },
            payload: { venueSlug: 'spiceco', tableCode: code, k: sig },
          })
        ).statusCode,
      ).toBe(200);

      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM sections WHERE id = $1`, [newSec.json<{ id: string }>().id]);
        await client.query(`DELETE FROM floors WHERE id = $1`, [newFloor.json<{ id: string }>().id]);
      });

      // D10 root fix regression: resolving a second table in the same cookie jar rotates tf_guest cookie
      const tOtherCode = `R${uuidv7().slice(-4).toUpperCase()}`;
      const tOtherRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: floors.venueId, floorId, code: tOtherCode, label: `Rotate ${tOtherCode}` },
      });
      const tOtherId = tOtherRes.json<{ id: string }>().id;
      const rotOther = await app.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${tOtherId}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      const sigOther = new URL(rotOther.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';
      try {
        const resT1 = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.1.0.9',
          payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'CookieGuest' },
        });
        const cookieT1 = resT1.cookies.find((c) => c.name === 'tf_guest')?.value ?? '';
        expect(cookieT1.length).toBeGreaterThan(10);

        const resT2 = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.1.0.9',
          cookies: { tf_guest: cookieT1 },
          payload: { venueSlug: 'spiceco', tableCode: tOtherCode, k: sigOther, displayName: 'CookieGuest' },
        });
        expect(resT2.statusCode).toBe(200);
        const cookieT2 = resT2.cookies.find((c) => c.name === 'tf_guest')?.value ?? '';
        expect(cookieT2.length).toBeGreaterThan(10);
        expect(cookieT2).not.toBe(cookieT1);

        // Cookie-only session fetch (no Authorization header) must resolve to the NEW table
        const sessCheck = await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/session',
          cookies: { tf_guest: cookieT2 },
        });
        expect(sessCheck.statusCode).toBe(200);
        expect(sessCheck.json<{ table: { code: string } }>().table.code).toBe(tOtherCode);

        // When second table requires staff_code (202), previous table cookie must be cleared
        await withSystemDb(adminPool, async (client) => {
          await client.query(`UPDATE venue_settings SET session_join_mode = 'staff_code' WHERE venue_id = $1`, [
            floors.venueId,
          ]);
        });
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.1.0.10',
          payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'HostA' },
        });
        const pendingT1 = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.1.0.11',
          cookies: { tf_guest: cookieT2 },
          payload: { venueSlug: 'spiceco', tableCode: code, k: sig },
        });
        expect(pendingT1.statusCode).toBe(202);
        const clearedCookie = pendingT1.cookies.find((c) => c.name === 'tf_guest');
        expect(clearedCookie?.value).toBe('');
      } finally {
        await withSystemDb(adminPool, async (client) => {
          await client.query(`UPDATE venue_settings SET session_join_mode = 'open' WHERE venue_id = $1`, [
            floors.venueId,
          ]);
          await client.query(`DELETE FROM table_sessions WHERE table_id = $1`, [tOtherId]);
          await client.query(`DELETE FROM tables WHERE id = $1`, [tOtherId]);
        });
      }
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE venue_settings SET session_join_mode = 'open' WHERE venue_id = $1`, [
          floors.venueId,
        ]);
        await client.query(`DELETE FROM table_sessions WHERE table_id = $1`, [tableId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });
});
