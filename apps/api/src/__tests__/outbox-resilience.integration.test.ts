import { ApiEnvSchema, parseEnv, uuidv7 } from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { io as ioClient } from 'socket.io-client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { signAccessToken } from '../lib/crypto.js';
import { isPooledDatabaseUrl, OutboxPublisher } from '../realtime/outbox-publisher.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:55432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@127.0.0.1:55432/tableflow';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('Step 4 Outbox LISTEN/NOTIFY Hardening (direct check + pg_terminate_backend)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);

  afterAll(async () => {
    await pool.end();
    await adminPool.end();
  });

  it('detects pooled DATABASE_URLs (pgbouncer, port 6543, pooler host) and logs a loud startup warning', async () => {
    expect(isPooledDatabaseUrl('postgresql://u:p@db.internal:5432/tableflow')).toBe(false);
    expect(isPooledDatabaseUrl('postgresql://u:p@db.internal:6543/tableflow')).toBe(true);
    expect(isPooledDatabaseUrl('postgresql://u:p@aws-0.pooler.supabase.com:5432/postgres')).toBe(true);
    expect(isPooledDatabaseUrl('postgresql://u:p@pg.internal:5432/db?pgbouncer=true')).toBe(true);

    const warnSpy = vi.fn();
    const fakeLogger = {
      warn: warnSpy,
      error: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    } as unknown as ConstructorParameters<typeof OutboxPublisher>[3];

    const fakeIo = { to: () => ({ emit: vi.fn() }) } as unknown as ConstructorParameters<typeof OutboxPublisher>[1];
    const fakeMetrics = { incOutboxPublished: vi.fn() } as unknown as ConstructorParameters<typeof OutboxPublisher>[2];

    const pub = new OutboxPublisher(
      pool,
      fakeIo,
      fakeMetrics,
      fakeLogger,
      1000,
      { databaseUrl: 'postgresql://tableflow_app:tableflow_app@aws-0.pooler.example:6543/tableflow?pgbouncer=true' },
    );

    pub.start();
    expect(warnSpy).toHaveBeenCalled();
    const warnMsg = warnSpy.mock.calls.map((c) => JSON.stringify(c)).join(' ');
    expect(warnMsg).toContain('OUTBOX_LISTEN_POOLED_URL');
    await pub.stop();
  });

  it('recovers <= 5s with zero lost events when pg_terminate_backend kills the LISTEN PID under load', async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      DIRECT_DATABASE_URL: adminDbUrl,
      REDIS_URL: redisUrl,
      ALLOW_DEGRADED_REDIS: 'false',
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'outbox-hardening-access-secret-min-32-01',
      JWT_REFRESH_SECRET: 'outbox-hardening-refresh-secret-min-32-02',
      GUEST_SESSION_SECRET: 'outbox-hardening-guest-secret-min-32-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });

    const app = await buildApp({ env, pool });
    const baseUrl = await app.fastify.listen({ port: 0, host: '127.0.0.1' });

    const tenantId = uuidv7();
    const venueId = uuidv7();
    const userId = uuidv7();
    const room = `venue:${venueId}:orders`;
    const staffToken = await signAccessToken(
      {
        kind: 'staff',
        userId,
        tenantId,
        venueId,
        role: 'owner',
        email: `outbox-owner-${tenantId.slice(-6)}@example.com`,
        name: 'Outbox Owner',
        permissions: ['order:view'],
      },
      env.JWT_ACCESS_SECRET,
    );

    await withSystemDb(adminPool, async (c) => {
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Outbox Resilience Tenant')`, [tenantId]);
      await c.query(`INSERT INTO venues (id, tenant_id, slug, name) VALUES ($1, $2, $3, 'Outbox Venue')`, [
        venueId,
        tenantId,
        `outbox-${tenantId.slice(-6)}`,
      ]);
    });

    const sock = ioClient(baseUrl, {
      auth: { token: staffToken },
      transports: ['websocket'],
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Socket join timeout'));
        }, 5000);
        const join = () => {
          sock.emit('room:join', room, (ack: { ok?: boolean }) => {
            clearTimeout(timer);
            if (ack.ok === true) resolve();
            else reject(new Error(`room:join failed: ${JSON.stringify(ack)}`));
          });
        };
        if (sock.connected) join();
        else sock.on('connect', join);
        sock.on('connect_error', reject);
      });

      // Wait for initial LISTEN connection and record its PostgreSQL backend PID
      const waitDeadline = Date.now() + 5000;
      while (!app.outboxPublisher.getListenerStatus().listening && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const initialStatus = app.outboxPublisher.getListenerStatus();
      expect(initialStatus.listening).toBe(true);
      expect(initialStatus.listenerPid).not.toBeNull();
      const killedPid = initialStatus.listenerPid;

      const receivedRounds = new Set<number>();
      let duplicateCount = 0;
      sock.on('event', (ev: { type?: string; payload?: { roundNo?: number } }) => {
        if (ev.type === 'order.submitted' && typeof ev.payload?.roundNo === 'number') {
          if (receivedRounds.has(ev.payload.roundNo)) {
            duplicateCount += 1;
          }
          receivedRounds.add(ev.payload.roundNo);
        }
      });

      // Insert 25 outbox events continuously while terminating the listener PID mid-stream
      const totalEvents = 25;
      const orderSessionId = uuidv7();
      for (let i = 0; i < totalEvents; i += 1) {
        if (i === 5 && killedPid !== null) {
          await adminPool.query(`SELECT pg_terminate_backend($1)`, [killedPid]);
        }
        await withSystemDb(adminPool, async (c) => {
          await c.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'order.submitted', $5::jsonb)`,
            [
              uuidv7(),
              tenantId,
              venueId,
              room,
              JSON.stringify({
                orderId: uuidv7(),
                sessionId: orderSessionId,
                number: `#OR-${i + 1}`,
                roundNo: i + 1,
              }),
            ],
          );
        });
        await new Promise((r) => setTimeout(r, 80));
      }

      // Assert zero lost events and listener re-LISTEN recovery <= 5 seconds
      const recoveryStart = Date.now();
      while (
        (receivedRounds.size < totalEvents ||
          !app.outboxPublisher.getListenerStatus().listening ||
          app.outboxPublisher.getListenerStatus().listenerPid === killedPid) &&
        Date.now() - recoveryStart < 5000
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const recoveryElapsedMs = Date.now() - recoveryStart;

      const finalStatus = app.outboxPublisher.getListenerStatus();
      expect(finalStatus.listening).toBe(true);
      expect(finalStatus.listenerPid).not.toBeNull();
      expect(finalStatus.listenerPid).not.toBe(killedPid);
      expect(finalStatus.reconnectCount).toBeGreaterThanOrEqual(1);
      expect(receivedRounds.size).toBe(totalEvents);
      expect(duplicateCount).toBe(0);
      expect(recoveryElapsedMs).toBeLessThanOrEqual(5000);
    } finally {
      sock.disconnect();
      await app.close();
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM outbox_events WHERE tenant_id = $1`, [tenantId]);
        await c.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [tenantId]);
      });
    }
  }, 20_000);
});
