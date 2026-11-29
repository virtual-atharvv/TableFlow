# Step 1 Verification — Real Stack Proof & Baseline Run

Date: 2026-11-29
Host OS: Debian GNU/Linux 13 (`trixie`), non-root user `elliot`, shell `zsh` / `bash`

## 1. Host Toolchain & Infrastructure Status

| Dependency | Version / Path | Status | Verification Command & Output |
|---|---|---|---|
| Node.js | `v22.23.5` (`/home/elliot/.nvm/versions/node/v22.23.5/bin/node`) | VERIFIED | `node -v` -> `v22.23.5` (exit 0) |
| pnpm | `9.15.4` (`/home/elliot/startup/node_modules/.bin/pnpm`) | VERIFIED | `./node_modules/.bin/pnpm -v` -> `9.15.4` (exit 0) |
| PostgreSQL | `17.12 (Debian 17.12-0+deb13u1)` (`/usr/lib/postgresql/17/bin/psql`) | VERIFIED | Ephemeral/local instance on `127.0.0.1:55432` via `scripts/with-local-stack.sh` |
| Redis | `7.4.2` (`/home/elliot/.local/bin/redis-server`, `redis-cli`) | VERIFIED | `redis-server --version` -> `Redis server v=7.4.2 sha=00000000:1 malloc=libc bits=64 build=682eeb2c936d11c8`; `redis-cli ping` -> `PONG` (exit 0) |
| k6 | `v2.4.0 (commit/dd9395906d, go1.26.11, linux/amd64)` (`/home/elliot/.local/bin/k6`) | VERIFIED | `k6 version` (exit 0) |
| Playwright browsers | `chromium-1255`, `chromium_headless_shell-1255`, `firefox-1572`, `webkit-2388`, `ffmpeg-1013` (`/home/elliot/.cache/ms-playwright/`) | VERIFIED | Downloaded via `playwright install chromium firefox webkit`; `ldd` shared-library checks passed with zero missing `.so` deps |
| Docker Engine + `docker compose` | `docker-compose-plugin 5.7.2`, `docker-buildx-plugin 0.39.0`, `containerd.io 2.4.2-4~debian.13~trixie`; NO `docker` binary/daemon | BLOCKED (sudo required) | `which docker` returned empty; `sudo -n true` failed (`sudo: a password is required`). Logged in `Mind.md -> HUMAN ACTIONS NEEDED`. Replaced compose services on this host with real native PG 17.12 + Redis 7.4.2 via `scripts/with-local-stack.sh`. |

## 2. Production Bugs Discovered & Fixed While Booting Real Redis (`ALLOW_DEGRADED_REDIS=false`)

1. **Bug: Socket.IO Redis Adapter crashed/rejected on boot with live Redis (`apps/api/src/realtime/gateway.ts`, `apps/api/src/app.ts`)**
   - When `RedisManager` connected to real Redis `7.4.2`, `createRealtimeGateway` called `redisClient.duplicate()`, inheriting `{ lazyConnect: true, enableOfflineQueue: false }`, and passed the unconnected clients directly to `createAdapter(pubClient, subClient)` without awaiting `.connect()`, attaching error listeners, or closing them on `BuiltApp.close()`.
   - Initial API test run against live Redis failed with **96 unhandled rejections** (`Error: Stream isn't writeable and enableOfflineQueue options is false`).
   - **Fix**: Updated `createRealtimeGateway` (`apps/api/src/realtime/gateway.ts`) to duplicate `pubClient`/`subClient` with `{ lazyConnect: true, enableOfflineQueue: true, retryStrategy }`, attach error listeners, await `Promise.all([pubClient.connect(), subClient.connect()])` before `io.adapter(createAdapter(pubClient, subClient))`, and expose `closeAdapter` wired into `BuiltApp.close()` (`apps/api/src/app.ts`).
   - Updated `RedisManager.checkHealth()` (`apps/api/src/lib/redis.ts`) to recover (`reconnect`) if a previously connected client transitions to `'end'`/`'close'`.

2. **Test Isolation Bug Exposed Under Shared Live Redis (`apps/api/src/__tests__/`)**
   - 11 existing integration test files hardcoded `ALLOW_DEGRADED_REDIS: 'true'` and shared seeded `manager@spiceco.local` / `waiter1@spiceco.local` logins from `127.0.0.1` across sequential suites, tripping the real Redis 5/60s login rate limit (`429`) once Redis went live.
   - Added `apps/api/src/__tests__/test-helpers.ts` (`testRedisConfig()` honoring `process.env.ALLOW_DEGRADED_REDIS`, plus `resetTestRateLimits()` clearing `rl:*` keys between independent suites in `beforeAll` without altering the production limiter).

## 3. Real Stack Proof (`ALLOW_DEGRADED_REDIS=false`, PG 17.12 + Redis 7.4.2)

### A. Migrations & Seed
Command: `./scripts/with-local-stack.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && ./node_modules/.bin/pnpm --filter @tableflow/db seed'` (exit 0)
- `prisma migrate deploy`: `3 migrations found in prisma/migrations`, `No pending migrations to apply.`
- `seed.ts`: `Demo venue (spiceco) already seeded with 45 items.`

### B. Cross-Instance Socket.IO Redis Adapter, Redis Pub/Sub & Rate Limit (`apps/api/src/__tests__/redis-adapter.integration.test.ts`)
Command: `./scripts/with-local-stack.sh ./node_modules/.bin/pnpm --filter @tableflow/api exec vitest run src/__tests__/redis-adapter.integration.test.ts` -> **exit 0 (3/3 passed in 385ms)**
Proved with `ALLOW_DEGRADED_REDIS=false`:
1. Both `app1` and `app2` report `GET /readyz` -> `200 { status: 'ready', checks: { postgres: 'up', redis: 'up' } }`; `strictDownApp` pointing to unreachable Redis reports `503 { status: 'unavailable', checks: { postgres: 'up', redis: 'down' } }`.
2. Client connected ONLY to `app2` receives direct `app1.io.to(room).emit('adapter:probe', ...)` AND a real PostgreSQL `outbox_events` row (`order.confirmed`) flushed by `app1.outboxPublisher.flushOnce()` (with `app2.outboxPublisher` disabled via `skipRealtime: true`) via Redis adapter pub/sub. Direct `ioredis` `publish`/`subscribe` returned `1` delivered subscriber and exact payload.
3. Cross-instance Redis rate limit: 3 `POST /v1/auth/login` requests on `app1` + 2 on `app2` allowed; live Redis counter `rl:login:127.0.0.1:<email>` verified at `'5'` with `TTL > 0`; 6th request on `app2` returned HTTP `429` (`RATE_LIMIT_EXCEEDED`) with `Retry-After`.

### C. Build, Typecheck, Lint, Unit, DB Integration & Coverage Runs
Executed under live PG 17.12 + Redis 7.4.2 (`ALLOW_DEGRADED_REDIS=false`):

| Command | Exit Code | Observed Result |
|---|---|---|
| `./node_modules/.bin/pnpm build` | `0` | 11 workspace packages built cleanly |
| `./node_modules/.bin/pnpm typecheck` | `0` | Clean across all packages |
| `./node_modules/.bin/pnpm lint` | `0` | Clean (`0` errors) across all packages |
| `./node_modules/.bin/pnpm test:unit` | `0` | All 10 unit-test packages passed (`78` unit tests across `25` files: `shared` 44/12, `console` 9/1, `api` 6/1, `games` 5/2, `guest` 3/2, `email` 3/2, `payments` 3/1, `ui` 2/1, `worker` 2/2, `db` 1/1) |
| `./node_modules/.bin/pnpm --filter @tableflow/db test:integration` | `0` | `rls.integration.test.ts`: **4/4 passed** (102ms) |
| `./node_modules/.bin/pnpm --filter @tableflow/api test:coverage` | `0` | **13 passed (13)** files, **35 passed (35)** tests (9.15s test time): **91.78% Stmts / 75.81% Branch / 96.74% Funcs / 91.78% Lines** (NOTE: `@tableflow/api` vitest config currently sets `branches: 75`, violating §1.5's 85% requirement) |
| `./node_modules/.bin/pnpm test:coverage` (root turbo) | **`1` (FAIL)** | **`@tableflow/shared` FAILED branch threshold (`93.18%` branches < `95%`)**: `bill.ts` 93.02%, `money.ts` 94.87%, `deals.ts` 84.61%, `routing.ts` 88.23%, `catalog.ts` 89.09%, `env.ts` 80%, `i18n.ts` 85.71%, `id.ts` 87.5%, `ordering.ts` 91.66%. Meanwhile 8 other packages (`guest`, `console`, `worker`, `ui`, `games`, `payments`, `email`, `db`) have NO `test:coverage` script and lack `@vitest/coverage-v8`. |

## 4. Adversarial re-verification — 2026-11-29 18:28 IST

This section supersedes historical completion wording above where it conflicts. It records commands run again in the current session.

| Check | Command / actual output | Verdict |
|---|---|---|
| Docker + Compose | `sudo -n apt-get update && sudo -n apt-get install -y docker.io docker-compose-v2` exited `1`: `sudo: a password is required`. `sudo -n true` then reported the container's `no new privileges` restriction. `docker` is absent from PATH. | BLOCKED; native stack is not Docker Compose proof. |
| Node/pnpm/k6/Redis | Node `v22.23.5` at `/home/elliot/.nvm/versions/node/v22.23.5/bin/node`; local pnpm `9.15.4`; Redis `7.4.2`; k6 `v2.4.0`. | VERIFIED |
| Browser install | Default cache install exited `1` with `EROFS …/.cache/ms-playwright/__dirlock`; workspace cache retry exited `1` after `getaddrinfo EAI_AGAIN cdn.playwright.dev`. Existing browser cache was sufficient to execute Chromium tests. | BLOCKED for install; E2E browser execution verified separately. |
| Native migration + seed | `./scripts/with-local-stack.sh … pnpm db:migrate … seed` exited `0`: `3 migrations found`, `No pending migrations to apply`, `Demo venue (spiceco) already seeded with 45 items.` | VERIFIED |
| Strict Redis multi-instance | Same native-stack command ran `apps/api/src/__tests__/redis-adapter.integration.test.ts`: `1 passed`, `3 passed (3)`, duration `1.63s` (tests `437ms`). The test requires `ALLOW_DEGRADED_REDIS=false`, creates two API instances, performs cross-instance Socket.IO delivery, raw Redis pub/sub, and cross-instance 429 rate limiting. | VERIFIED |
| Build/type/lint/unit | `pnpm build && pnpm typecheck && pnpm lint && pnpm test:unit` exited `0`: build `10/10`, typecheck `17/17`, lint `17/17`, unit `16/16`; shared `45` tests; the bill property test printed `10,000 golden fuzz inputs`. | VERIFIED |
| Enforced coverage | `pnpm test:coverage --force` generated fresh summaries: shared `99.8%` lines / `97.35%` branches and API `95.56%` / `85.88%`. `money.ts`, `bill.ts`, and all state-machine files report `100%` branches. | VERIFIED |

The complete evidence classification and reopened phase ledger are in [gap-report.md](gap-report.md).

---

## 5. Fresh Post-Edit Verification Run — 2026-11-29 19:10 IST

Executed after fixing `OutboxPublisher.stop()` shutdown draining (`apps/api/src/realtime/outbox-publisher.ts`), enforcing P6 waiter section visibility/authorization (`apps/api/src/routes/service-requests.ts`), adding concurrent `Promise.all` claim race (`billing.integration.test.ts`), adding EN/HI receipt tax/service-charge/rounding snapshots (`packages/email/src/receipt.test.ts`), and adding live Call-Waiter floor-pulse latency assertion (`apps/e2e/src/multi-context.spec.ts`):

| Check | Command | Exit | Observed Output |
|---|---|---:|---|
| Host binaries | `node -v`, `pnpm -v`, `redis-server --version`, `k6 version`, `psql --version` | `0` | Node `v22.23.5`, pnpm `9.15.4`, Redis `7.4.2`, k6 `v2.4.0`, PostgreSQL `17.12` |
| Docker / sudo | `which docker`, `sudo -n true` | `1` | `docker` missing from `PATH`; `sudo` blocked (`no new privileges` / password required) |
| Playwright browsers | `chromium.launch()`, `webkit.launch()`, `firefox.launch()` | `0` / `1` | `chromium 159.0.8154.6` & `webkit 27.2` launch cleanly; `firefox 1572` blocked in sandbox (`CanCreateUserNamespace() clone() failure: ENOSYS`) |
| Migrate + Seed | `with-local-stack.sh` `db:migrate` + `seed` | `0` | `3 migrations found`, `No pending migrations to apply.`, `Demo venue (spiceco) already seeded with 45 items.` |
| Strict Redis adapter | `vitest run src/__tests__/redis-adapter.integration.test.ts` (`ALLOW_DEGRADED_REDIS=false`) | `0` | `3 passed (3)` in `489ms` (`/readyz` 200/503, cross-instance Socket.IO + outbox pub/sub, shared Redis `429`) |
| Compiled API `/readyz` + `k6` smoke | `node apps/api/dist/server.js` + `curl /readyz` + `k6 run infra/k6/smoke.js` | `0` | `{"status":"ready","checks":{"postgres":"up","redis":"up"}}`; `150` reqs (`9.90/s`), `0.00%` failed, `p(95) = 7.21ms` |
| Build / Typecheck / Lint | `pnpm build && pnpm typecheck && pnpm lint` | `0` | `10/10` build, `17/17` typecheck, `17/17` lint (`0` errors) |
| Root `pnpm test` | `pnpm test` (12 packages, 16 tasks) | `0` | `16 successful, 16 total`; `@tableflow/api` `18/18` files, `50/50` tests, `0` unhandled rejections |
| Enforced Coverage | `pnpm test:coverage --force` | `0` | `shared 99.8% L / 97.35% B` (`money.ts`, `bill.ts`, `state-machines/**` `100%`), `api 95.55% L / 85.91% B`, `console 88.1% L / 72.21% B`, `guest 75.76% L / 75.65% B`, `worker 88.49% L / 87.71% B`, `email 93.22% L / 92.55% B`, `games 88.65% L / 83.07% B`, `payments 99.73% L / 78.44% B`, `ui 100%`, `db unit 98.93% L / 84.21% B` |
| DB RLS integration | `pnpm --filter @tableflow/db test:integration` | `0` | `4 passed (4)` in `175ms` (`>= 40` tables `FORCE ROW LEVEL SECURITY` + all 3 append-only triggers) |
| Backup & Restore drill | `./scripts/backup-restore-drill.sh` | `0` | `18,088,837 bytes`, `58` RLS policies, `3` append-only triggers, `1300 ms` RTO |
