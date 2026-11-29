# Honest Guest Performance & Latency Report — Session 04

Date: 2026-11-29  
Verifier: Adversarial-Verifier-04

## 1. Standalone Lighthouse & `@next/bundle-analyzer` Status (Host/Offline Blockers)

| Tool | Check | Observed Output | Status |
|---|---|---|---|
| `lighthouse` CLI | `which lighthouse` & `ls node_modules/.bin/lighthouse` | Exit `2`: `ls: cannot access 'node_modules/.bin/lighthouse': No such file or directory` | **MISSING** offline (listed in `Mind.md §8`; keeps **P3 `in_progress`**) |
| `@next/bundle-analyzer` | `ls node_modules/@next/bundle-analyzer` | Exit `2`: `ls: cannot access 'node_modules/@next/bundle-analyzer': No such file or directory` (and `pnpm add -D ... --offline` fails with `ERR_PNPM_NO_OFFLINE_META`) | **MISSING** offline (listed in `Mind.md §8`) |

## 2. Initial JS Bundle Audit & Reduction (`/t/[tableCode]/page`)

Computed from `apps/guest/.next/app-build-manifest.json` using per-chunk `gzip -c` byte sizing (`scripts/check-guest-bundle.mjs`, wired into `@tableflow/guest`'s `build` script so builds fail above `150 KB gz` = `153,600 B`).

### Before (Session 03 / Baseline)
- Next First Load JS: `158 kB` (`52.2 kB` route + `105 kB` shared)
- Per-chunk gzipped breakdown:
  - `static/chunks/webpack-62c99804dc0cc793.js`: `1,690 gz`
  - `static/chunks/0f77e470-999e52be864d1ba0.js`: `52,971 gz`
  - `static/chunks/659-c6f83c7504fa5576.js`: `50,589 gz`
  - `static/chunks/main-app-857df9a02b91e29c.js`: `240 gz`
  - `static/chunks/318-a4766ee3278e4a98.js` (contained eager `zod` + `socket.io-client`): `25,366 gz`
  - `static/chunks/app/t/[tableCode]/page-fced10b157d1f4e8.js` (contained eager modal sheets & games UI): `26,622 gz`
- **Baseline Total**: **`157,478 gz bytes`** (`153.79 KiB gz` — **3,878 B over** the `153,600 B` `150 KB gz` ceiling).

### Root Optimizations Applied
1. Created zero-Zod browser entrypoint `@tableflow/shared/client` (`packages/shared/src/client.ts`) exporting pure runtime helpers (`uuidv7`, `CURRENCY_EXPONENTS`, `getCurrencyExponent`, `formatMinorCurrency`, `getLocaleDirection`, `translate`, `computeUnitPriceWithModifiers`), removing `zod` schemas from the guest initial client bundle while keeping full TypeScript type imports (`import type`).
2. Split all 6 modal sheets (`BillAndPaySheet`, `CallWaiterSheet`, `CartAndOrdersDrawer`, `EngageSheet`, `ItemDetailSheet`, `ReceiptAndReviewSheet`) behind `next/dynamic(..., { ssr: false })` and lazy-loaded `socket.io-client` (`import('socket.io-client')`) after boot.
3. Enforced CI build gate in `scripts/check-guest-bundle.mjs` via `apps/guest/package.json` (`"build": "next build && node ../../scripts/check-guest-bundle.mjs"`).

### After (Observed Output from `pnpm --filter @tableflow/guest build`)
```text
Route (app)                              Size     First Load JS
┌ ○ /                                    141 B           106 kB
├ ○ /_not-found                          980 B           106 kB
├ ○ /manifest.webmanifest                0 B                0 B
├ ƒ /r/[token]                           141 B           106 kB
├ ƒ /t/[tableCode]                       11.9 kB         117 kB
└ ƒ /tv/leaderboard                      141 B           106 kB
+ First Load JS shared by all            105 kB
  ├ chunks/0f77e470-999e52be864d1ba0.js  52.9 kB
  ├ chunks/659-c6f83c7504fa5576.js       50.5 kB
  └ other shared chunks (total)          2.07 kB

    3595 raw      1863 gz  static/chunks/webpack-eda362132fb52961.js
  167090 raw     52944 gz  static/chunks/0f77e470-999e52be864d1ba0.js
  200470 raw     50470 gz  static/chunks/659-c6f83c7504fa5576.js
     462 raw       211 gz  static/chunks/main-app-857df9a02b91e29c.js
   36357 raw     11947 gz  static/chunks/app/t/[tableCode]/page-ea26101314cbeef6.js
TOTAL /t/[tableCode]/page JS: 407974 raw bytes, 117435 gz bytes (budget <= 153600 gz bytes)
```
- **Savings**: `157,478 gz bytes` -> **`117,435 gz bytes`** (**-40,043 B / -25.43%**, `36,165 B` headroom below `153,600 B`).

## 3. Core Web Vitals Under Playwright CDP Slow 4G + 4x CPU Throttling

Throttling profile in `apps/e2e/src/a11y-rtl-perf.spec.ts`:
- `Network.emulateNetworkConditions`: `downloadThroughput = 200 * 1024` (~1.6 Mbps Slow 4G), `uploadThroughput = 93750` (750 Kbps), `latency = 150 ms`
- `Emulation.setCPUThrottlingRate`: `rate = 4` (4x CPU slowdown)

### Before SSR Catalog Pre-fetch (Client-Only Fetch After Hydration)
```text
GUEST_THROTTLED_PERF_METRICS {"ttfbMs":150,"domContentLoadedMs":363,"fcpMs":368,"lcpMs":2236,"inpMs":48,"cls":0,"jsTransferBytes":130570,"scriptCount":5}
Error: expect(received).toBeLessThanOrEqual(2000) -> Received: 2236 (FAILING)
```
Adversarial CDP throttling caught a real regression hidden by earlier unthrottled runs: client-only catalog fetching delayed LCP until `2,236 ms` (`> 2,000 ms` budget).

### After SSR Catalog Pre-fetch (`apps/guest/src/app/t/[tableCode]/page.tsx`)
Server Component `/t/[tableCode]/page.tsx` pre-fetches public venue + menu (`cache: 'no-store'`) and passes `initialVenue` + `initialMenu` into `GuestDiningApp`, eliminating blank client-only menu loading:
```text
GUEST_THROTTLED_PERF_METRICS {"ttfbMs":150,"domContentLoadedMs":417,"fcpMs":416,"lcpMs":416,"inpMs":40,"cls":0,"jsTransferBytes":117340,"scriptCount":4}
✓ 3 meets guest menu route Core Web Vitals & JS payload budgets under CDP Slow 4G + 4x CPU throttling (1.7s)
```
- `LCP`: `416 ms` (`<= 2000 ms` target)
- `INP`: `40 ms` (`<= 200 ms` target, real click interaction under 4x CPU throttling)
- `CLS`: `0` (`<= 0.05` target)
- Runtime `jsTransferBytes` across loaded scripts: `117,340 B` (`<= 153,600 B` budget)

## 4. Statistical Confirm-to-KDS Latency & `LISTEN/NOTIFY` Outbox Impact

Command: `./scripts/with-local-stack.sh node scripts/bench-confirm-kds.mjs`
- Topology: `30` concurrent authenticated KDS device sockets across `6` prep stations (`5` per station), `100` concurrent guest clients across `18` tables firing live `PUT /v1/guest/cart/items` background traffic (`31,205` cart ops), and `300` sequential `POST /v1/orders/:id/confirm` measurements across multi-station menu items.
- Idle DB transaction rate (`pg_stat_database` `xact_commit + xact_rollback`):
  ```text
  IDLE_DB_XACT_RATE legacy_50ms_qps=13.67 (ticks=59) listen_notify_1s_qps=1.33 listening=true fallback_ms=1000
  ```
  Replacing the `50 ms` outbox poll (D12) with PostgreSQL `LISTEN/NOTIFY` trigger (`0004_outbox_notify`) + `1000 ms` fallback poll reduced idle DB transactions by **~10.3x** (`13.67 qps -> 1.33 qps`).
- Confirm-to-KDS WebSocket latency (`n = 300`):
  ```text
  STATISTICAL_CONFIRM_TO_KDS {"n":300,"p50":175.95,"p95":231.04,"p99":292.06,"max":787.27,"kdsClients":30,"backgroundGuestClients":100,"backgroundCartOps":31205}
  ```
  - `p50 = 175.95 ms`, `p95 = 231.04 ms` (`< 500 ms` target), `p99 = 292.06 ms`, `max = 787.27 ms`.
