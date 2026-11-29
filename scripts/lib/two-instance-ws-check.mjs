#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireGuest = createRequire(path.join(rootDir, 'apps/guest/package.json'));
const { io: ioClient } = await import(pathToFileURL(requireGuest.resolve('socket.io-client')).href);

async function waitForReady(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.ok) {
        return;
      }
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`API at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

function startApiProcess(port) {
  return spawn('node', ['apps/api/dist/server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      API_PORT: String(port),
      API_HOST: '127.0.0.1',
      ALLOW_DEGRADED_REDIS: 'false',
      NODE_ENV: process.env.NODE_ENV ?? 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function run() {
  const port1 = Number(process.env.C04_PORT_1 ?? '4011');
  const port2 = Number(process.env.C04_PORT_2 ?? '4012');
  const url1 = `http://127.0.0.1:${port1}`;
  const url2 = `http://127.0.0.1:${port2}`;

  const p1 = startApiProcess(port1);
  const p2 = startApiProcess(port2);
  let sock = null;
  let restored = true;
  let authHeaders = {};
  let firstItemId = null;
  let origAvail = true;

  try {
    await Promise.all([waitForReady(url1), waitForReady(url2)]);

    const loginRes = await fetch(`${url1}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' }),
    });
    if (!loginRes.ok) {
      throw new Error(`Login on instance 1 failed: ${loginRes.status}`);
    }
    const { accessToken } = await loginRes.json();
    authHeaders = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };

    const menuRes = await fetch(`${url1}/v1/admin/menus`, { headers: authHeaders });
    if (!menuRes.ok) {
      throw new Error(`GET /v1/admin/menus failed: ${menuRes.status}`);
    }
    const menuData = await menuRes.json();
    const firstItem = menuData.items[0];
    if (!firstItem) {
      throw new Error('Seeded menu has zero items');
    }
    firstItemId = firstItem.id;
    origAvail = firstItem.is_available;
    const venueRoom = `venue:${menuData.venueId}:menu`;

    sock = ioClient(url2, { auth: { token: accessToken }, transports: ['websocket'] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket connect/join timeout on instance 2')), 8000);
      sock.on('connect', () => {
        sock.emit('room:join', venueRoom, (ack) => {
          clearTimeout(timer);
          if (ack?.ok) resolve();
          else reject(new Error(`room:join failed on instance 2: ${JSON.stringify(ack)}`));
        });
      });
      sock.on('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const receivedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for cross-instance event on instance 2')), 8000);
      sock.on('event', (ev) => {
        if (ev.type === 'menu.availability_changed' && ev.payload?.itemId === firstItemId) {
          clearTimeout(timer);
          resolve(ev);
        }
      });
    });

    restored = false;
    const toggleRes = await fetch(`${url1}/v1/admin/items/${firstItemId}/availability`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ isAvailable: !origAvail }),
    });
    if (!toggleRes.ok) {
      throw new Error(`PATCH availability on instance 1 failed: ${toggleRes.status}`);
    }

    const ev = await receivedPromise;
    console.log(
      `TWO_INSTANCE_REDIS_ADAPTER_OK instance1=${port1} instance2=${port2} seq=${ev.seq} room=${ev.room}`,
    );
  } finally {
    if (!restored && firstItemId) {
      await fetch(`${url1}/v1/admin/items/${firstItemId}/availability`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ isAvailable: origAvail }),
      }).catch(() => undefined);
    }
    if (sock) {
      sock.disconnect();
    }
    p1.kill('SIGTERM');
    p2.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    if (!p1.killed) p1.kill('SIGKILL');
    if (!p2.killed) p2.kill('SIGKILL');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
