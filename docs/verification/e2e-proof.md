# Step 4 End-to-End & Live Console Verification Proof

Verification Date: 2026-11-29  
Verifier: Adversarial Verifier Session 1 (Step 4)  
Environment: Native PostgreSQL `17.12` (`127.0.0.1:55432`, `FORCE ROW LEVEL SECURITY` under non-superuser `tableflow_app`), Redis `7.4.2` (`127.0.0.1:6379`, `ALLOW_DEGRADED_REDIS=false`), Node `v22.23.5`, pnpm `9.15.4`, `@playwright/test@1.65.1` (Chromium `1255`), `@axe-core/playwright@4.10.2`.

---

## 1. Live Console Wiring (`apps/console`)
Prior to Step 4, `apps/console` (`ConsoleShell` in `apps/console/src/App.tsx`) mutated only local React `useState` arrays with zero network or WebSocket integration. Step 4 wired live runtime behavior behind `<ConsoleShell live />`:
- Added [apps/console/src/lib/console-api.ts](file:///home/elliot/startup/apps/console/src/lib/console-api.ts) implementing REST calls (`fetch` with staff Bearer auth and automatic `refreshToken` rotation) for staff login/logout, floor & table management, service-request acknowledge/resolve, order confirm/reject/void, KDS stations & ticket state transitions (`bump` / `serve` / `recall`), cashier desk (open bills, cash capture, bill adjustment, refunds), admin catalog/86/deals/settings/reports/audit, and reconnect state catch-up (`/v1/sync`).
- Updated [apps/console/src/main.tsx](file:///home/elliot/startup/apps/console/src/main.tsx), [apps/console/src/App.tsx](file:///home/elliot/startup/apps/console/src/App.tsx), and [apps/console/src/components/FloorEditor.tsx](file:///home/elliot/startup/apps/console/src/components/FloorEditor.tsx) for staff sign-in, active-tab API refresh, persistent Socket.IO room subscriptions (`venue:{venueId}:orders`, `venue:{venueId}:floor`, `venue:{venueId}:bills`, `venue:{venueId}:station:{stationId}`, `venue:{venueId}:catalog`), `/v1/sync` catch-up, and live SVG `data-pulse="true"` pulse rendering on `needs_help` tables.
- Console coverage unit suite: `2` files, `11` tests passing (`88.02%` lines, `71.63%` branches, `77.77%` functions).

---

## 2. Production Bugs Discovered & Fixed by Live 4-Context Playwright E2E
Running real Chromium contexts against live Fastify + Next.js + Vite preview exposed 6 concrete integration defects that unit/API-only tests had missed:
1. **Guest build-time API base URL (`apps/guest/src/lib/guest-api.ts`)**: switched `process.env.NEXT_PUBLIC_API_URL` access to dot notation so Next.js inlines the build-time URL into the browser bundle.
2. **Bearer precedence over browser cookie (`apps/api/src/plugins/auth.ts`)**: `guest` and `staff_or_device_or_guest` auth policies previously checked the browser context cookie (`tf_guest`) before an explicit `Authorization: Bearer ...` header, causing cross-table session confusion when two tabs in one browser context opened different tables (`T01` and `T02`/`T03`). Explicit `Authorization: Bearer` now takes precedence.
3. **Infinite Socket.IO reconnect loop (`apps/guest/src/components/GuestDiningApp.tsx`)**: object references (`sessionSnap`, `venue`, `locale`) in the WebSocket `useEffect` dependency array tore down and recreated the socket + re-fetched guest endpoints on every state tick. Replaced with primitive ID dependencies (`guestToken`, `sessionId`, `venueId`) + refs.
4. **Loopback offline false-positive & payment retry idempotency (`apps/guest/src/components/GuestDiningApp.tsx`)**: cart updates previously aborted before `fetch()` when `navigator.onLine === false` (reported on isolated loopback-only NICs even with a reachable API); now attempts live HTTP PUT first and queues to IndexedDB only on non-`GuestApiError` network errors. Also rotates `pendingPayIdemRef` on `4xx` responses inside `onCreatePaymentIntent` so retrying after a `409` stale-version error issues a fresh idempotency key (`201`).
5. **Already-paid line claims, failed payment sync, rejected alternatives UI & RTL `?lang=` (`packages/shared/src/schemas/billing.ts`, `apps/api/src/routes/billing-sync.ts`, `apps/guest/src/**`)**: derived `isPaid` from settled `payment_allocations` so subsequent `By Item` claims do not resubmit already-paid lines (`409`); surfaced `payment.failed` claim-preservation banner in `BillAndPaySheet`; rendered rejected order alternatives + server ack banner on main page; propagated `?lang=ar` to initial RTL direction; swapped bottom bar wrapper to semantic `<footer>`.
6. **Outbox dispatch polling (`apps/api/src/realtime/outbox-publisher.ts`)**: reduced default `pollIntervalMs` from `250 ms` to `50 ms` so cross-context `Confirm -> KDS` dispatch consistently meets the `< 500 ms` p95 SLO end to end.

---

## 3. Clean Post-Edit Execution Evidence
Executed sequentially after all Step 4 code, CI, script, and `.gitignore` edits (`NEXT_PUBLIC_API_URL=http://localhost:4000`, `VITE_API_URL=http://localhost:4000`, `ALLOW_DEGRADED_REDIS=false`):

```bash
TURBO_UI=false NO_COLOR=1 CI=1 NEXT_PUBLIC_API_URL=http://localhost:4000 VITE_API_URL=http://localhost:4000 \
  ./scripts/with-local-stack.sh bash -c '
    ./node_modules/.bin/pnpm build &&
    ./node_modules/.bin/pnpm typecheck &&
    ./node_modules/.bin/pnpm lint &&
    ./node_modules/.bin/pnpm test:coverage --force &&
    ./node_modules/.bin/pnpm --filter @tableflow/db test:integration &&
    ./node_modules/.bin/pnpm test:e2e
  '
```

### Workspace Build, Typecheck, Lint & Integration Summary
- `pnpm build`: exit `0` (`10 successful, 10 total`); `@tableflow/guest` route `/t/[tableCode]` = `52 kB` (`157 kB` First Load JS); `@tableflow/console` main JS = `400.82 kB` (`116.30 kB` gzip).
- `pnpm typecheck`: exit `0` (`17 successful, 17 total`).
- `pnpm lint`: exit `0` (`17 successful, 17 total`).
- `pnpm --filter @tableflow/db test:integration`: exit `0` (`1` file, `4 passed`: dynamic `>=40` tenant table RLS `SELECT`/`UPDATE`/`DELETE` isolation, `audit_logs`/`order_events`/`loyalty_ledger` append-only triggers under both `tableflow_app` & superuser `tableflow`, partial unique active-session index).

### Enforced Package Coverage (`pnpm test:coverage --force`, `16 successful, 16 total`)
| Package | Files / Tests | Statements / Lines | Branches | Functions |
|---|---:|---:|---:|---:|
| `@tableflow/shared` (incl. `money.ts` `100%`, `bill.ts` `100%`, `state-machines/**` `100%`) | 12 / 45 | 99.8% | 97.35% | 100% |
| `@tableflow/api` (`branches >= 85%` enforced) | 17 / 47 | 95.52% | 85.51% | 99.2% |
| `@tableflow/worker` | 2 / 5 | 88.49% | 87.71% | 85.71% |
| `@tableflow/console` | 2 / 11 | 88.02% | 71.63% | 77.77% |
| `@tableflow/guest` | 3 / 5 | 76.02% | 75.23% | 70.73% |
| `@tableflow/ui` | 1 / 3 | 100% | 100% | 100% |
| `@tableflow/games` | 2 / 5 | 89% | 83.67% | 84% |
| `@tableflow/payments` | 1 / 4 | 99.73% | 78.44% | 100% |
| `@tableflow/email` | 2 / 5 | 91.66% | 72.15% | 94.11% |
| `@tableflow/db` (unit suite; `rls.integration.test.ts` runs via `test:integration`) | 1 / 4 | 8.86% (mostly unexecuted seed scripts) | 76.47% | 71.42% |

### Playwright 4-Context E2E, Accessibility, RTL & Web Vitals (`pnpm test:e2e`, `4 passed (24.5s)`)
1. **`passes real browser axe-core (color-contrast enabled) across Guest & Console screens`** (`11.4s`):
   - Zero violations in real Chromium across Guest `/t/[tableCode]` Menu, Cart & Orders dialog, Bill & Pay dialog, and Console `/orders` tabs (`Floor`, `Orders`, `KDS`, `Cashier`, `Admin`).
2. **`renders Arabic RTL layout with dir="rtl" and zero horizontal overflow on mobile`** (`359ms`):
   - Mobile `390x844` on `?lang=ar` renders `[dir="rtl"]` with computed CSS `direction === 'rtl'` and `scrollWidth <= clientWidth`.
3. **`meets guest menu route Core Web Vitals & JS payload budgets in Chromium`** (`308ms`):
   - Observed: `GUEST_PERF_METRICS {"ttfbMs":9,"domContentLoadedMs":39,"fcpMs":48,"cls":0,"jsTransferBytes":157807}` (`ttfbMs < 600`, `fcpMs < 1800`, `cls < 0.1`, `jsTransferBytes < 358400`; Next build `/t/[tableCode]` `52 kB` route / `157 kB` First Load JS). Note: full standalone `lighthouse` CLI audit was not run.
4. **`executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms`** (`9.3s`):
   - Simultaneous browser contexts: **Guest A**, **Guest B**, **Waiter** (`waiter1@spiceco.local`), **Kitchen** (`manager@spiceco.local`).
   - **(a)** Dual QR scan (`T01`, same session code) -> shared cart sync -> Guest A order -> Waiter 5x confirm -> Kitchen KDS real-time ticket creation:
     **`CONFIRM_TO_KDS_LATENCY_MS samples=[160,199,111,139,107] p50=139 p95=199`** (< `500 ms` SLO) -> Kitchen bump/serve -> both guests display `Served`.
   - **(b)** Table `T02` order -> Waiter reject (`"Tandoor oven cooling"`) -> guest displays `REJECTED`, rejection reason, and interactive `Suggested alternatives` dish sheet.
   - **(c)** Guest A `Call waiter` (`Water Refill`) -> Waiter Floor map pulsing SVG table (`g[data-table-code="T01"][data-pulse="true"]`) -> `Acknowledge` -> Guest A displays `"Your server acknowledged your request and is on the way."`.
   - **(d)** `T01` `By Item` split claim between Guest A & Guest B -> `10%` vs `15%` tips -> mock checkout -> bill settled -> itemized receipt queued; verified in PostgreSQL: `table_sessions.status = 'closed'`, `bills.balance_minor = '0'`, `receipts.status = 'queued'`.
   - **(e)** `T03` claimed item -> mock `payment.failed` webhook (`card_declined`) -> guest displays failure banner with claim preserved -> retry succeeds via `UPI / QR`.
   - **(f)** Stale bill version `409` induced by concurrent Cashier `₹1` discount adjustment -> guest displays bill-updated notice, reloads latest version without losing claimed `Release` selection, rotates idempotency key on retry, and settles bill in full.

---

## 4. `.gitignore` & CI Updates
- Fixed [/.gitignore](file:///home/elliot/startup/.gitignore) with `!.env.production.example` right under `!.env.example`. Verified with `git check-ignore -v .env .env.example .env.production.example`: `.env` stays ignored (`.gitignore:13:.env`), while `.env.production.example` (containing `CHANGE_ME` placeholders only) and `.env.example` remain tracked.
- Added root `"test:e2e"` script in [/package.json](file:///home/elliot/startup/package.json), `"env": ["NEXT_PUBLIC_API_URL", "VITE_API_URL"]` on `build` in [/turbo.json](file:///home/elliot/startup/turbo.json), and `e2e` + `test:coverage` enforcement in [/.github/workflows/ci.yml](file:///home/elliot/startup/.github/workflows/ci.yml).

---

## 5. Fresh Post-Edit E2E Pass (2026-11-29 19:09 IST)
Re-executed `./node_modules/.bin/pnpm test:e2e` against the freshly built stack (`NEXT_PUBLIC_API_URL=http://localhost:4000`, `VITE_API_URL=http://localhost:4000`, `ALLOW_DEGRADED_REDIS=false`):
- **Result**: `6 passed (40.6s)` (exit `0`).
- **Scenarios (a)–(f)**:
  - **`CONFIRM_TO_KDS_LATENCY_MS samples=[280,214,319,260,268] p50=268 p95=319`** (`< 500 ms` SLO).
  - **`CALL_WAITER_PULSE_LATENCY_MS=303`** (`< 1000 ms` SLO from Guest `Notify Server` click to live SVG `g[data-table-code="T01"][data-pulse="true"]`).
- **Accessibility, RTL & Vitals (`a11y-rtl-perf.spec.ts`)**:
  - `axe-core` (with color-contrast enabled): `0` violations across Guest Menu/Cart/Bill & Console Floor/Orders/KDS/Cashier/Admin.
  - Arabic RTL (`?lang=ar`, `390x844`): `[dir="rtl"]` visible, computed `direction === 'rtl'`, `scrollWidth <= clientWidth`.
  - Chromium Web Vitals: `GUEST_PERF_METRICS {"ttfbMs":15,"domContentLoadedMs":46,"fcpMs":68,"lcpMs":308,"cls":0,"jsTransferBytes":158078}`.
- **UI Flows (`ui-flows.spec.ts`)**: Admin `86` -> Guest `'Sold out'` live sync + restore, Floor `T12` nudge & `T18` QR rotation persistence, and 2-browser cross-table Tic-Tac-Toe Socket.IO sync all passed.
