# Step 5 Load Benchmark, Redis Cache & Extended UI Verification Proof

Verification Date: 2026-11-29  
Verifier: Adversarial Verifier Session 1 (Step 5 + P1/P2/P5/P9 Closure)  
Environment: Native PostgreSQL `17.12` (`127.0.0.1:55432`), Redis `7.4.2` (`127.0.0.1:6379`, `ALLOW_DEGRADED_REDIS=false`), Node `v22.23.5`, pnpm `9.15.4`, `k6 v2.4.0`, `@playwright/test@1.65.1` (Chromium `1255`).

---

## 1. Live `k6` Load Benchmark & Bottleneck Fix

### Baseline Run (`task-3705`, before Redis public catalog cache)
Executing unmodified `infra/k6/smoke.js` and `tests/load/k6-dining-flow.js` (`steady_dining_peak` up to `300 VUs` + `dinner_rush_spike` up to `600 VUs`, `K6_VENUE_SLUG=spiceco`) against a compiled API instance (`node apps/api/dist/server.js`):
- `infra/k6/smoke.js` (`5 VUs / 15s`): **`SMOKE_EXIT=0`** — `150` reqs (`9.9/s`), `0.00%` failed, `p(95) = 5.42 ms` (`< 150 ms`).
- `tests/load/k6-dining-flow.js` (`4m25s`, `300 -> 600 VUs`): **`FLOW_EXIT=99` (THRESHOLD CROSSED)**:
  - `138,507` HTTP requests (`521.03 req/s`), `0.00%` failed (`184,676 / 184,676` checks passed), `med = 24.26 ms`, **`p(95) = 647.96 ms > 150 ms`**.
  - **Root cause**: `GET /v1/public/venues/:slug` and `GET /v1/public/venues/:slug/menu` ran uncached multi-query PostgreSQL transactions on every request, saturating the 20-connection DB pool at 521 req/s.

### Fix Implemented ([apps/api/src/lib/public-cache.ts](file:///home/elliot/startup/apps/api/src/lib/public-cache.ts))
- Added Redis short-TTL (`3s`) read-through caching (`tf:pub:venue:{slug}` and `tf:pub:menu:{ver}:{slug}:{locale}`) on `GET /v1/public/venues/:slug` and unfiltered `GET /v1/public/venues/:slug/menu` (`apps/api/src/routes/public-catalog.ts`). Filtered queries (`q`, `dietary`, `excludeAllergens`, `maxSpice`, `at`) bypass cache cleanly, and Redis errors degrade gracefully to PostgreSQL.
- Wired immediate atomic invalidation (`invalidatePublicVenueCache` -> `DEL tf:pub:venue:{slug}` + `INCR tf:pub:menuver:{slug}`) into all catalog & ops mutations in `apps/api/src/routes/admin-catalog.ts` and `apps/api/src/routes/admin-ops.ts`.
- Covered by [apps/api/src/lib/public-cache.test.ts](file:///home/elliot/startup/apps/api/src/lib/public-cache.test.ts) (`100%` coverage on `public-cache.ts`).

### Post-Fix Re-Run (`task-3850`, `exit 0`)
- `infra/k6/smoke.js`: **`SMOKE_EXIT=0`** — `150` reqs (`9.91/s`), `0.00%` failed, **`avg = 3.55 ms`, `med = 3.18 ms`, `p(95) = 5.61 ms`**.
- `tests/load/k6-dining-flow.js` (`4m25s`, `300 -> 600 VUs`, `K6_VENUE_SLUG=spiceco`): **`FLOW_EXIT=0`**:
  - **`208,854`** HTTP requests (**`785.33 req/s`**, `2.6 GB` transferred), **`0.00%` failed** (`278,472 / 278,472` checks passed: `readyz 200`, `venue 200`, `menu 200`, `menu budget < 120KB`).
  - `http_req_duration{kind:read}`: `avg = 3.59 ms`, `med = 1.45 ms`, `p(90) = 8.1 ms`, **`p(95) = 15.1 ms`** (`< 150 ms` SLO — `42.9x` faster p95 vs baseline).
  - **Honest scope note**: `K6_QR_SIG` was omitted during localhost k6 load because `POST /v1/guest/sessions/resolve` enforces a `20 req/min` per-IP limiter (`qr:${request.ip}`), so `kind:write` transactions (`0` executed here) require multi-IP distributed load generators for peak write benchmarking.

---

## 2. Extended Playwright E2E, Game Realtime Sync & Component Timer Fixes

1. **P1 Live Admin `86` -> Guest Cache-Bypass Fix & E2E ([GuestDiningApp.tsx](file:///home/elliot/startup/apps/guest/src/components/GuestDiningApp.tsx), [guest-api.ts](file:///home/elliot/startup/apps/guest/src/lib/guest-api.ts), [ui-flows.spec.ts](file:///home/elliot/startup/apps/e2e/src/ui-flows.spec.ts))**:
   - Added `cache: 'no-store'` bypass on Socket.IO `'menu.availability_changed'` / `'menu.published'` refetches (`fetchPublicMenu(..., true)`) so browsers do not serve the `max-age=15` cached menu after an instant 86.
   - E2E (`ui-flows.spec.ts`) proves Manager toggles `Dahi Puri Chaat` (`PATCH /v1/admin/items/:id/availability`) -> Guest `/t/T11` flips `Select` -> disabled `Sold out` in real time -> Manager restores -> Guest re-enables `Select`.
2. **P2 FloorEditor Persistence & QR Key Rotation E2E ([ui-flows.spec.ts](file:///home/elliot/startup/apps/e2e/src/ui-flows.spec.ts))**:
   - Manager clicks SVG table `T12` -> `Nudge Right (+20px)` -> PostgreSQL confirms `tables.x` persisted `+20` (and restores original coordinate cleanly).
   - Manager selects `T18` -> `Rotate QR Key` (`POST /v1/admin/tables/:id/qr/rotate`) -> PostgreSQL confirms `table_qr_keys.key_version` incremented cleanly.
3. **P9 2-Browser Cross-Table Game Realtime Sync ([GuestDiningApp.tsx](file:///home/elliot/startup/apps/guest/src/components/GuestDiningApp.tsx), [ui-flows.spec.ts](file:///home/elliot/startup/apps/e2e/src/ui-flows.spec.ts))**:
   - Wired `GuestDiningApp.tsx` to join `game:${roomId}` Socket.IO rooms and handle `'game.lobby'`, `'game.state'`, and `'game.finished'` events via `fetchGuestGameRoom`.
   - E2E proves Guest A (`T13`) hosts `tictactoe` (`cross_table`) -> Guest B (`T14`) joins lobby -> alternating `X` and `O` moves synchronize live across both browsers (`1.3s`).
4. **P5 KDS Fake-Timer Escalation & Allergy Alert UI ([KdsBoard.test.tsx](file:///home/elliot/startup/apps/console/src/components/KdsBoard.test.tsx))**:
   - Exercised `KdsBoard` under `vi.useFakeTimers()`, advancing across the `300s` floor thresholds (`+155s` warn `#d97706`, `+305s` urgent `#dc2626`, `+385s` overdue `#991b1b` + `OVERDUE` badge) and asserting `<div role="alert">ALLERGY ALERT: PEANUTS, SESAME</div>`.
5. **P3 Chromium LCP Measurement & `@tableflow/db` Vitest Config**:
   - Added `largest-contentful-paint` PerformanceObserver to [a11y-rtl-perf.spec.ts](file:///home/elliot/startup/apps/e2e/src/a11y-rtl-perf.spec.ts). Observed **`GUEST_PERF_METRICS {"ttfbMs":9,"domContentLoadedMs":29,"fcpMs":44,"lcpMs":232,"cls":0,"jsTransferBytes":158078}`** (`lcpMs < 2000`, `cls < 0.1`, `fcpMs < 1800`).
   - Excluded fixture file `src/demo-catalog-data.ts` alongside `src/seed.ts` in [packages/db/vitest.config.ts](file:///home/elliot/startup/packages/db/vitest.config.ts) and tested `createPgPool`/`createPrismaClient` in [context.unit.test.ts](file:///home/elliot/startup/packages/db/src/__tests__/context.unit.test.ts), raising `@tableflow/db` unit coverage to **`98.93%`** lines / **`84.21%`** branches / **`85.71%`** functions.

---

## 3. Clean Final Verification Pass (`task-3850`, exit `0`)
- `pnpm build`: `10 successful, 10 total`
- `pnpm typecheck`: `17 successful, 17 total`
- `pnpm lint`: `17 successful, 17 total`
- `pnpm test:coverage --force`: `16 successful, 16 total`:
  - `@tableflow/shared`: `12` files / `45` tests (`99.8%` L / `97.35%` B / `100%` F; `money.ts`, `bill.ts`, `state-machines/**` all `100%`)
  - `@tableflow/api`: `18` files / `49` tests (`95.56%` L / `85.88%` B / `99.22%` F; `public-cache.ts` `100%`)
  - `@tableflow/db`: `1` unit file / `5` tests (`98.93%` L / `84.21%` B / `85.71%` F) + `test:integration` (`4/4` PG RLS/triggers passing)
  - `@tableflow/worker`: `2` files / `5` tests (`88.49%` L / `87.71%` B / `85.71%` F)
  - `@tableflow/console`: `3` files / `12` tests (`88.1%` L / `72.21%` B / `77.77%` F)
  - `@tableflow/guest`: `4` files / `7` tests (`75.76%` L / `75.65%` B / `70.9%` F)
  - `@tableflow/ui`: `1` file / `3` tests (`100%`)
  - `@tableflow/games`: `2` files / `5` tests (`88.48%` L / `82.56%` B / `84%` F)
  - `@tableflow/payments`: `1` file / `4` tests (`99.73%` L / `78.44%` B / `100%` F)
  - `@tableflow/email`: `2` files / `5` tests (`91.66%` L / `72.15%` B / `94.11%` F)
- `pnpm test:e2e`: **`6 passed (28.2s)`**, `CONFIRM_TO_KDS_LATENCY_MS samples=[207,179,147,110,105] p50=147 p95=207`.

### Remaining Host / CI-Only External Items
- Docker Engine & Compose stacks (`sudo` password needed locally; `.github/workflows/ci.yml` covers PostgreSQL + Redis in CI)
- Standalone `lighthouse` CLI audit (`lighthouse` binary not cached offline in sandbox; Chromium CDP PerformanceObserver verified `lcpMs=232`, `fcpMs=44`, `cls=0`, `158,078 B` JS)
- Distributed multi-IP `k6` write benchmark (`K6_QR_SIG`), live Stripe/Razorpay/Resend staging webhooks, and physical VoiceOver/TalkBack device verification.
