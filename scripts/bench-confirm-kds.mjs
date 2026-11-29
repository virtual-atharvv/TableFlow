import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createPgPool, withSystemDb } from '../packages/db/dist/index.js';
import { ApiEnvSchema, parseEnv, uuidv7 } from '../packages/shared/dist/index.js';
import { buildApp } from '../apps/api/dist/app.js';
import { OutboxPublisher } from '../apps/api/dist/realtime/outbox-publisher.js';

const requireGuest = createRequire(new URL('../apps/guest/package.json', import.meta.url));
const { io: ioClient } = await import(pathToFileURL(requireGuest.resolve('socket.io-client')).href);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

async function getDbXactCount(pool) {
  const res = await pool.query(
    `SELECT (xact_commit + xact_rollback)::bigint AS xacts FROM pg_stat_database WHERE datname = current_database()`,
  );
  return Number(res.rows[0]?.xacts ?? 0);
}

async function run() {
  const runtimeDbUrl =
    process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:55432/tableflow';
  const adminDbUrl =
    process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@127.0.0.1:55432/tableflow';
  const runtimePool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);

  const env = parseEnv(ApiEnvSchema, {
    NODE_ENV: 'test',
    DATABASE_URL: runtimeDbUrl,
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    ALLOW_DEGRADED_REDIS: 'false',
    LOG_LEVEL: 'silent',
    JWT_ACCESS_SECRET: 'bench-access-secret-minimum-32-chars-01',
    JWT_REFRESH_SECRET: 'bench-refresh-secret-minimum-32-chars-02',
    GUEST_SESSION_SECRET: 'bench-guest-secret-minimum-32-chars-03',
    QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  });

  const built = await buildApp({ env, pool: runtimePool });
  const baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

  const createdStationIds = [];
  const createdDeviceIds = [];
  const createdTableIds = [];
  const createdSessionIds = [];
  const createdOrderIds = [];
  const kdsSockets = [];
  let stopBg = false;
  let bgTasks = [];

  try {
    // 1. Measure idle DB transactions/sec: 50ms polling (old D12) vs LISTEN/NOTIFY + 1000ms fallback
    await built.outboxPublisher.stop();

    const oldPoller = new OutboxPublisher(
      runtimePool,
      built.io,
      built.metrics,
      built.fastify.log,
      50,
    );
    // Simulate legacy 50ms polling only (without LISTEN) using direct flushOnce interval
    let legacyTicks = 0;
    const x0 = await getDbXactCount(adminPool);
    const legacyTimer = setInterval(() => {
      legacyTicks += 1;
      void oldPoller.flushOnce();
    }, 50);
    await new Promise((r) => setTimeout(r, 3000));
    clearInterval(legacyTimer);
    await oldPoller.stop();
    const x1 = await getDbXactCount(adminPool);
    const legacyQps = Number(((x1 - x0) / 3).toFixed(2));

    // Now start real LISTEN/NOTIFY + 1000ms fallback OutboxPublisher
    built.outboxPublisher.start();
    await new Promise((r) => setTimeout(r, 500));
    const listenerStatus = built.outboxPublisher.getListenerStatus();
    const x2 = await getDbXactCount(adminPool);
    await new Promise((r) => setTimeout(r, 3000));
    const x3 = await getDbXactCount(adminPool);
    const listenQps = Number(((x3 - x2) / 3).toFixed(2));

    console.log(
      `IDLE_DB_XACT_RATE legacy_50ms_qps=${legacyQps} (ticks=${legacyTicks}) listen_notify_1s_qps=${listenQps} listening=${listenerStatus.listening} fallback_ms=${listenerStatus.pollIntervalMs}`,
    );

    // 2. Setup auth, venue, stations, 30 KDS sockets, and 100 guest clients
    await built.redis.getClient()?.flushdb();

    const [mgrLogin, waiterLogin] = await Promise.all([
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
    const managerToken = mgrLogin.json().accessToken;
    const waiterToken = waiterLogin.json().accessToken;

    const floorsRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json();
    const venueId = floors.venueId;
    const floorId = floors.floors[0].id;

    // Ensure 6 prep stations exist (canonical non-chaos stations) and enroll 30 concurrent KDS sockets across them
    const stRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/stations',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const canonicalStations = stRes
      .json()
      .stations.filter((s) => !s.name.startsWith('Chaos-') && s.name !== 'Other');
    const stationIds = canonicalStations.slice(0, 6).map((s) => s.id);
    while (stationIds.length < 6) {
      const s = await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, name: `Bench Station ${stationIds.length + 1}`, color: '#ea580c', sort: 99 },
      });
      const sid = s.json().id;
      stationIds.push(sid);
      createdStationIds.push(sid);
    }

    // Track ticket creation callbacks by orderId across the 30 KDS sockets
    const pendingOrderWaiters = new Map();
    for (let i = 0; i < 30; i += 1) {
      const targetStationId = stationIds[i % stationIds.length];
      const enroll = await built.fastify.inject({
        method: 'POST',
        url: '/v1/devices/enroll',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, kind: 'kds', name: `Bench-KDS-${i}`, stationId: targetStationId },
      });
      const { deviceId, deviceToken } = enroll.json();
      createdDeviceIds.push(deviceId);

      const sock = ioClient(baseUrl, { auth: { deviceToken }, transports: ['websocket'] });
      kdsSockets.push(sock);
      await new Promise((resolve, reject) => {
        sock.on('connect', () => {
          sock.emit('room:join', `venue:${venueId}:station:${targetStationId}`, (ack) => {
            if (ack?.ok) resolve();
            else reject(new Error(`KDS ${i} room join failed`));
          });
        });
        sock.on('connect_error', reject);
      });
      sock.on('event', (ev) => {
        if (ev.type === 'kds.ticket.created') {
          const oid = ev.payload?.orderId;
          const cb = pendingOrderWaiters.get(oid);
          if (cb) {
            pendingOrderWaiters.delete(oid);
            cb(performance.now());
          }
        }
      });
    }

    // Load all simple items without modifiers or age check across stations
    const menuRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu',
    });
    const simpleItems = menuRes
      .json()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items))
      .filter((i) => i.isAvailable && !i.requiresAgeCheck && i.modifierGroupIds.length === 0 && i.variants.length === 0);
    if (simpleItems.length === 0) {
      throw new Error('No simple menu items found for benchmark');
    }
    const simpleItem = simpleItems[0];

    // Raise max_open_orders_per_session & lower order_cooldown_s temporarily for 300-order benchmark
    await withSystemDb(adminPool, async (c) => {
      await c.query(
        `UPDATE venue_settings SET max_open_orders_per_session = 500, order_cooldown_s = 0 WHERE venue_id = $1`,
        [venueId],
      );
    });

    // Create 18 isolated bench tables & spawn 100 guest sessions/tokens (reusing tables via participants)
    const runTag = uuidv7().replace(/-/g, '').slice(-6).toUpperCase();
    const guestTokens = [];
    for (let t = 0; t < 18; t += 1) {
      const code = `Z${runTag}${String(t + 1).padStart(2, '0')}`;
      const tbl = await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code, label: `Bench ${code}` },
      });
      if (tbl.statusCode !== 201) {
        throw new Error(`Table create failed for ${code}: ${tbl.statusCode} ${tbl.body}`);
      }
      const tableId = tbl.json().id;
      createdTableIds.push(tableId);
      const rot = await built.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${tableId}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      if (rot.statusCode !== 200) {
        throw new Error(`QR rotate failed for ${tableId}: ${rot.statusCode} ${rot.body}`);
      }
      const sig = new URL(rot.json().qrUrl).searchParams.get('k');
      // 6 participants per table (~108 guests -> keep first 100)
      for (let p = 0; p < 6 && guestTokens.length < 100; p += 1) {
        const res = await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: `10.88.${Math.floor(guestTokens.length / 20)}.${(guestTokens.length % 20) + 1}`,
          payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: `BenchGuest-${guestTokens.length}` },
        });
        if (res.statusCode !== 200) {
          throw new Error(`Resolve failed for ${code}: ${res.statusCode} ${res.body}`);
        }
        const body = res.json();
        guestTokens.push(body.guestToken);
        if (!createdSessionIds.includes(body.sessionId)) {
          createdSessionIds.push(body.sessionId);
        }
      }
    }

    // Pre-submit 300 guest orders across the 18 bench tables and multiple menu items/stations
    const orderIdsToConfirm = [];
    for (let i = 0; i < 300; i += 1) {
      const gTok = guestTokens[(i % 18) * 6] ?? guestTokens[0];
      const itemChoice = simpleItems[i % simpleItems.length] ?? simpleItem;
      await built.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${gTok}` },
        payload: { itemId: itemChoice.id, qty: 1 },
      });
      const ord = await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${gTok}`, 'idempotency-key': `bench-ord-${i}-${uuidv7()}` },
        payload: { ageConfirmed: false },
      });
      if (ord.statusCode !== 201) {
        throw new Error(`Order submit failed at ${i}: ${ord.statusCode} ${ord.body}`);
      }
      const oid = ord.json().id;
      orderIdsToConfirm.push(oid);
      createdOrderIds.push(oid);
    }

    // Start 100 background guest clients generating live cart PUT traffic concurrently
    let bgCartOps = 0;
    bgTasks = guestTokens.map(async (tok, idx) => {
      let step = 0;
      while (!stopBg) {
        step += 1;
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${tok}` },
          payload: { itemId: simpleItem.id, qty: (step % 3) + 1 },
        });
        bgCartOps += 1;
        await new Promise((r) => setTimeout(r, 40 + (idx % 30)));
      }
    });

    // Confirm all 300 orders and measure confirm -> KDS WS delivery latency
    const samplesMs = [];
    for (const oid of orderIdsToConfirm) {
      const t0 = performance.now();
      const arrivalPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingOrderWaiters.delete(oid);
          reject(new Error(`Timeout waiting for KDS ticket for ${oid}`));
        }, 5000);
        pendingOrderWaiters.set(oid, (t1) => {
          clearTimeout(timer);
          resolve(t1 - t0);
        });
      });

      const confRes = await built.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${oid}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      });
      if (confRes.statusCode !== 200) {
        throw new Error(`Confirm failed for ${oid}: ${confRes.statusCode} ${confRes.body}`);
      }
      const lat = await arrivalPromise;
      samplesMs.push(Math.round(lat * 100) / 100);
    }

    stopBg = true;
    await Promise.all(bgTasks);

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const summary = {
      n: sorted.length,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted[sorted.length - 1] ?? 0,
      kdsClients: kdsSockets.length,
      backgroundGuestClients: guestTokens.length,
      backgroundCartOps: bgCartOps,
    };
    console.log(`STATISTICAL_CONFIRM_TO_KDS ${JSON.stringify(summary)}`);
    if (summary.n < 300 || summary.p95 >= 500) {
      throw new Error(`SLO failed: ${JSON.stringify(summary)}`);
    }
  } catch (err) {
    console.error('BENCH_RUN_ERROR:', err);
    throw err;
  } finally {
    stopBg = true;
    await Promise.allSettled(bgTasks);
    for (const s of kdsSockets) {
      s.disconnect();
    }
    await built.close();
    try {
      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `UPDATE venue_settings SET max_open_orders_per_session = 10, order_cooldown_s = 15`,
        );
      });
      await withSystemDb(adminPool, async (c) => {
        if (createdSessionIds.length > 0) {
          await c.query(
            `UPDATE table_sessions SET status = 'closed', closed_at = COALESCE(closed_at, NOW()) WHERE id = ANY($1::uuid[])`,
            [createdSessionIds],
          );
          await c.query(`DELETE FROM outbox_events WHERE room = ANY($1::text[])`, [createdSessionIds.map((id) => `session:${id}`)]);
          await c.query(`DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id = ANY($1::uuid[]))`, [createdSessionIds]);
        }
        if (createdOrderIds.length > 0) {
          await c.query(`DELETE FROM outbox_events WHERE payload->>'orderId' = ANY($1::text[])`, [createdOrderIds]);
        }
        if (createdDeviceIds.length > 0) {
          await c.query(`DELETE FROM devices WHERE id = ANY($1::uuid[])`, [createdDeviceIds]);
        }
        if (createdStationIds.length > 0) {
          await c.query(`DELETE FROM stations WHERE id = ANY($1::uuid[])`, [createdStationIds]);
        }
        if (createdTableIds.length > 0) {
          await c.query(`UPDATE tables SET status = 'blocked', updated_at = NOW() WHERE id = ANY($1::uuid[])`, [createdTableIds]);
        }
      });
    } catch (cleanupErr) {
      console.error('BENCH_CLEANUP_WARN:', cleanupErr);
    }
    await runtimePool.end();
    await adminPool.end();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
