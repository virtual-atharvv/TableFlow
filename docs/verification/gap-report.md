# Step 2 Honest Verification Gap Report

Audit Date: 2026-11-29
Auditor Role: Adversarial Verifier (trusting repository files and real execution output over prior `Mind.md` claims)

**Status Taxonomy:**
- **VERIFIED**: Directly proven by real execution command & observed output in Step 1/2.
- **CODE-ONLY**: Implementation/config/script exists in repo, never executed end-to-end or wired into runtime.
- **UNVERIFIED**: Required acceptance test, threshold, or drill does not exist or has incomplete assertion scope.
- **FAILING**: Explicitly ran and failed a spec/CI gate.

---

## 1. Cross-Cutting §1.5 & Infrastructure Gates

| Criterion (§1.5 / §16 / Step 2) | Status | Observed Evidence / Gap |
|---|---|---|
| `packages/shared` >= 95% lines & branches | **FAILING** | `pnpm --filter @tableflow/shared test:coverage` exited **`1`**: `98.60%` stmts/lines, **`93.18%` branches (< 95% threshold)** (`deals.ts` 84.61%, `routing.ts` 88.23%, `catalog.ts` 89.09%, `bill.ts` 93.02%, `money.ts` 94.87%). |
| Money + State Machines = 100% branch | **FAILING** | `state-machines/**` hits `100%` branches, **HOWEVER** `money.ts` is at **`94.87%`** (uncovered lines `146, 165`) and `bill.ts` is at **`93.02%`** (line `184`). `packages/shared/vitest.config.ts` does NOT enforce per-file `100%` branch globs. |
| Bill/split property tests >= 10k cases | **VERIFIED** | `packages/shared/src/__tests__/bill.test.ts` lines 92–136 ran `fc.assert(..., { numRuns: 10000 })` (`1329ms`, pass); `money.test.ts` runs `2000` cases. |
| `apps/api` >= 85% lines AND branches | **FAILING** | `pnpm --filter @tableflow/api test:coverage` (under real PG 17.12 + Redis 7.4.2, `ALLOW_DEGRADED_REDIS=false`): `91.78%` lines, **`75.81%` branches (< 85% §1.5 mandate)**. `apps/api/vitest.config.ts` weakened `branches: 75`. |
| UI logic/hooks >= 70% (`guest`, `console`, satellite packages) | **UNVERIFIED** | `apps/guest`, `apps/console`, `apps/worker`, `packages/ui`, `packages/games`, `packages/payments`, `packages/email`, `packages/db` lack `"test:coverage"` scripts and `@vitest/coverage-v8` (`ERR_LOAD_URL` when invoked). |
| Real Redis (`ALLOW_DEGRADED_REDIS=false`) pub/sub, rate limit, Socket.IO adapter | **VERIFIED** | Fixed live `gateway.ts` adapter connect bug (`7aaf35b`); `redis-adapter.integration.test.ts` (`3/3` pass) + all `13` API suites (`35/35` pass) green on Redis 7.4.2. |
| Redis-down mid-flight chaos drill | **UNVERIFIED** | Only initial boot refusal is tested (`crypto-rate.unit.test.ts` + `redis-adapter.integration.test.ts`); mid-run Redis kill -> REST continues -> `/readyz` flips 503/degraded -> Redis restart recovers `/readyz` 200 is not exercised. |
| DB-pause / DB-drop chaos drill (§16 / P10) | **UNVERIFIED** | Zero automated test drops/pauses PostgreSQL or simulates connection failures during active API/worker execution. |
| Playwright multi-context §2.2 E2E (`apps/e2e`) | **UNVERIFIED / CODE-ONLY UI** | Zero Playwright specs exist in repo. **Critical finding**: `apps/console/src/App.tsx` (lines 83–398) mutates only local `React.useState` arrays with **zero `fetch()` calls and zero Socket.IO connection** — Console browsers do not communicate with `apps/api`. |
| RLS cross-tenant isolation across ALL tenant tables | **PARTIALLY VERIFIED (gap)** | `packages/db/src/__tests__/rls.integration.test.ts` (`4/4` pass) checks `ENABLE/FORCE RLS`, 0-row empty context, and cross-tenant `SELECT` across `>= 40` tables, plus `sections` INSERT & `venues` UPDATE & `audit_logs` trigger. **Gaps**: `order_events` and `loyalty_ledger` append-only triggers are untested, and cross-tenant `UPDATE`/`DELETE` across every tenant-scoped table are untested. |
| `axe-core` WCAG 2.2 AA on key screens | **UNVERIFIED (real contrast)** | `apps/guest/src/components/GuestDiningApp.test.tsx` (`513, 1030`), `apps/guest/src/app/page.test.tsx:19`, `apps/console/src/App.test.tsx:30`, `packages/ui/src/Button.test.tsx:17` all disable `color-contrast` in jsdom (`rules: { 'color-contrast': { enabled: false } }`). No real Chromium Playwright `axe` scan has run. |
| RTL smoke (§13.5 / P10) | **FAILING / CODE-ONLY** | Only `getLocaleDirection('ar-SA')` unit check exists (`packages/shared/src/__tests__/events-env-i18n.test.ts:146-147`). Neither `apps/guest` nor `apps/console` renders `dir="rtl"` in JSX/DOM or runs a Playwright/jsdom RTL layout test. |
| Lighthouse budgets on guest menu route (`/t/[tableCode]`) | **UNVERIFIED** | Next.js build prints route bundle size, **never** ran Lighthouse audit against live served `/t/[tableCode]` for LCP/CLS/INP/performance score. |
| Docker Compose (`infra/docker-compose.yml`, `infra/prod/docker-compose.prod.yml`) | **CODE-ONLY** | Host lacks `docker` binary and passwordless `sudo` (see `Mind.md -> HUMAN ACTIONS NEEDED`). Native PG 17.12 + Redis 7.4.2 exercised instead. |
| k6 load & spike (`tests/load/k6-dining-flow.js`, `infra/k6/smoke.js`) | **CODE-ONLY** | Scripts exist (`k6 v2.4.0` now installed), never executed against a running API server. |

---

## 2. Phase-by-Phase Audit (`implementation.md` §8 & §18)

| Phase | Previous Claim (`Mind.md`) | Criterion / Acceptance Test (§8 & §18) | Honest Status | Exact Evidence / Gap |
|---|---|---|---|---|
| **P0 — Foundation** | `done` / `yes` | `pnpm build` / `typecheck` / `lint` / `test:unit` | **VERIFIED** | All 11 packages build/typecheck/lint exit `0`; `78` unit tests (`25` files) pass. |
| P0 | done | `GET /readyz` OK with PG + Redis (`ALLOW_DEGRADED_REDIS=false`) | **VERIFIED** | `redis-adapter.integration.test.ts` (`3/3` pass): `200 ready` with live Redis 7.4.2; `503 unavailable` when down. |
| P0 | done | Login, refresh rotation, reuse detection, PIN, RBAC, outbox->WS | **VERIFIED** | `auth-rbac-outbox.integration.test.ts` (`6/6` pass under real Redis & PG). |
| P0 | done | Coverage `shared >= 95%`, `api >= 85%` lines & branches | **FAILING** | `shared` branches `93.18%`; `api` branches `75.81%`; `db`/`worker`/UI coverage unconfigured. |
| P0 | done | RLS across every tenant table & append-only triggers (`audit_logs`, `order_events`, `loyalty_ledger`) | **UNVERIFIED** | `rls.integration.test.ts` covers `audit_logs` only (missing `order_events` & `loyalty_ledger` trigger tests and dynamic `UPDATE`/`DELETE` across all tenant tables). |
| P0 | done | Docker Compose local + CI full stack green | **CODE-ONLY / UNVERIFIED** | No `docker` daemon (`sudo` blocked); CI missing `apps/e2e` job; `.gitignore` hides `.env.production.example`. |
| **P1 — Catalog & Admin basics** | `done` / `yes` | 45-item seed + `< 120 KB gz` menu + ETag 304 + DST/overnight schedules | **VERIFIED** | `catalog.test.ts` (`5/5`) + `catalog.integration.test.ts` (`2/2` pass). |
| P1 | done | 86 toggle emits event -> greys item on connected phone within 2s | **VERIFIED (API) / UNVERIFIED (Browser)** | Verified via Socket.IO client in `catalog.integration.test.ts`; never verified browser-to-browser (`apps/console` `AdminMenuManager` calls local `useState`, not API). |
| P1 | done | Complete allergen filter test matrix & `catalog.ts` branches | **UNVERIFIED** | `catalog.ts` branch coverage is `89.09%`; `admin-catalog.ts` branches only `65.45%`. |
| **P2 — Floor, Tables, QR, Sessions** | `done` / `yes` | Scan -> session works; tamper QR -> 403 + audit; rotated QR invalidated | **VERIFIED** | `qr-sessions.integration.test.ts` (`3/3` pass). |
| P2 | done | 20 parallel QR scans race -> 1 active session + join modes + A4 SVG sheet + idle expiry | **VERIFIED** | `qr-sessions.integration.test.ts` (`20 parallel scans` -> 1 session; `staff_code`/`host_approval`; `expireIdleSessions`). |
| P2 | done | Admin floor editor UI wired to live API + branch coverage | **CODE-ONLY / UNVERIFIED** | `admin-floor.ts` branches `62.22%`; `ConsoleShell` `FloorEditor` mutates local state only (`App.tsx:132-167`). |
| **P3 — Guest menu, cart, ordering** | `done` / `yes` | 2-phone shared cart sync, idempotent submit, stock partial-accept, cooldown 429, cancel-before-confirm | **VERIFIED (API)** | `guest-ordering.integration.test.ts` (`2/2` pass). |
| P3 | done | Client-tampered prices ignored/rejected by server (§8 F3 acceptance) | **UNVERIFIED** | `guest-ordering.integration.test.ts` never sends forged price fields or tests price lock across mid-session menu edit. |
| P3 | done | Playwright: two phones, one table, shared cart -> place order | **UNVERIFIED** | No Playwright E2E test exists anywhere. |
| P3 | done | Lighthouse budgets met on `/t/[tableCode]` (JS <= 150 KB gz, LCP <= 2.0 s) | **UNVERIFIED** | Build reports static chunk size only (`~155 KB` uncompressed); no Lighthouse audit run against Next runtime. |
| **P4 — Staff orders & table ops** | `done` / `yes` | Double-confirm lock (`200` + `409`), confirm->fire `< 500 ms` local, reject, void RBAC, transfer/merge | **VERIFIED (API)** | `staff-orders.integration.test.ts` (`2/2` pass; `[200, 409]`, `< 500ms` inject+flush). |
| P4 | done | Console `/orders` live inbox wired to API + browser Confirm -> KDS latency `< 500 ms p95` | **CODE-ONLY / UNVERIFIED** | `ConsoleShell` (`/orders`) is local `useState` (`App.tsx:203-239`); no Playwright cross-context confirm->KDS timing exists; `staff-orders.ts` branches `76.79%`. |
| P4 | done | Auto-accept threshold matrix + reject alternatives UI | **UNVERIFIED** | Auto-accept matrix & guest alternative items notification untested end-to-end. |
| **P5 — Kitchen Display System** | `done` / `yes` | Routing rules, device tokens, start/bump/recall/serve + station isolation | **VERIFIED (API)** | `kds.integration.test.ts` (`1/1` pass) + `routing.ts` (`88.23%` br) + `kds.test.ts` (`2/2`). |
| P5 | done | Chaos test (60 s network drop -> reconnect `/v1/sync` with zero missing/duplicate tickets) | **UNVERIFIED** | `kds.integration.test.ts:251-297` disconnects Socket.IO and immediately injects `/v1/sync` (no 60s duration/offline queue test, `apps/console` KDS UI not connected to live WS/API, `kds.ts` branches `67.07%`). |
| P5 | done | Timer thresholds tested with component fake timers & 100% allergy banner rendering | **UNVERIFIED** | `kds.test.ts` tests pure helper math; `KdsBoard` UI threshold timers with fake clock untested against live timers. |
| **P6 — Call waiter & live floor map** | `done` / `yes` | Request coalescing, 30s cooldown, SLA escalator, ack/resolve, WS floor events | **VERIFIED (API)** | `service-requests.integration.test.ts` (`1/1` pass). |
| P6 | done | Browser tap -> live floor map pulse `< 1 s p95` + section filtering UI | **UNVERIFIED** | `apps/console` `/floor` does not subscribe to Socket.IO or call `/v1/service-requests`; `service-requests.ts` branches `73.84%`. |
| **P7 — Billing, split, tip, payments** | `done` / `yes` | Bill/split property tests (10k cases) + webhook dedupe/out-of-order + claim locks + stale 409 + reconciler + refunds | **VERIFIED (API/Math, except branch cap)** | `bill.test.ts` (`10k` cases pass); `billing.integration.test.ts` (`4/4` pass). |
| P7 | done | `bill.ts` and `money.ts` **100% branch coverage** (§8 F8) | **FAILING** | `bill.ts` branches = `93.02%` (missing line 184); `money.ts` branches = `94.87%` (missing lines 146, 165). |
| P7 | done | 2-guest browser E2E split-by-item, tips, fail+retry keeping claims, stale bill 409 recovery, zero balance close | **UNVERIFIED** | Never tested in Playwright across real API + UI (`billing.ts` branches `76.95%`, `billing-sync.ts` branches `71.59%`). |
| **P8 — Receipts & reviews** | `done` / `yes` | Localized EN/HI HTML + `%PDF-1.4` email + signed `/v1/r/:token` + bounce/complaint webhook + non-gated Google link + urgent alerts | **VERIFIED (Unit/API)** | `packages/email` (`3/3`), `apps/worker` (`2/2`), `receipts-reviews.integration.test.ts` (`1/1`). |
| P8 | done | Receipt queue worker triggered in full E2E session close + worker coverage | **UNVERIFIED** | `apps/worker` coverage unmeasured; E2E payment->receipt-queued->delivered flow untested in browser. |
| **P9 — Wi-Fi, Rewards, Games** | `done` / `yes` | Deterministic games + 200-run property tests, Wi-Fi gate, loyalty ledger + bill discount, WS game sync | **VERIFIED (Unit/API)** | `packages/games` (`5/5`), `engagement.integration.test.ts` (`2/2` pass). |
| P9 | done | Cross-table reconnect 30s window & forfeit timeout + `engagement.ts` branches | **UNVERIFIED** | `engagement.ts` branches `71.92%`; disconnect/forfeit timeout branch untested. |
| **P10 — Admin completeness, reports, hardening** | `done` / `yes` | Deals simulator, settings audit, CSV formula injection protection, RBAC/IDOR matrix, Helmet headers | **VERIFIED (API)** | `admin-ops-security.integration.test.ts` (`2/2`), `admin-ops.ts` (`98.98%` lines / `81.19%` br). |
| P10 | done | API `branches >= 85%`, `shared >= 95%` enforced in CI/Vitest config | **FAILING** | `apps/api/vitest.config.ts` loosened to `branches: 75` (actual `75.81%`); `@tableflow/shared` failing `95%` at `93.18%`. |
| P10 | done | k6 load/soak + DB-pause & Redis-down chaos + real browser axe-core (contrast enabled) + RTL DOM smoke | **CODE-ONLY / UNVERIFIED** | k6 scripts never executed; DB-pause drill non-existent; `axe-core` contrast disabled in jsdom; RTL DOM rendering missing. |
| **P11 — Launch readiness** | `done` / `yes` | PG 17.12 backup/restore drill (`702 ms` RTO), runbooks, alerts, quickstarts | **VERIFIED (partial)** | `scripts/backup-restore-drill.sh` verified (`702ms`), runbooks & alerts authored. |
| P11 | done | Prod compose rehearsal, `.env.production.example` git tracking, Playwright E2E gate, §22 sign-off | **FAILING / CODE-ONLY** | `.gitignore` (`Line 14: .env.*`) ignores `.env.production.example`; `docker` missing (sudo needed); E2E & staging rehearsal incomplete. |

---

## 3. Priority Remediation Queue (Steps 3 & 4 Scope)
1. **Step 3 — Enforce §1.5 thresholds & close branches**:
   - Raise `packages/shared/vitest.config.ts` with `100%` branch/line/fn/stmt globs for `src/money.ts`, `src/bill.ts`, and `src/state-machines/**/*.ts`, plus close uncovered branches in `money.ts`, `bill.ts`, `deals.ts`, `routing.ts`, `catalog.ts`, `env.ts`, `i18n.ts`, `id.ts`, `ordering.ts`, `events.ts`, `schemas/engagement.ts`.
   - Raise `apps/api/vitest.config.ts` `thresholds.branches` from `75` to `85` (and exclude `src/__tests__/**`).
   - Add API unit/integration branch tests across `admin-audit.ts`, `admin-catalog.ts`, `admin-floor.ts`, `kds.ts`, `ops.ts`, `billing-sync.ts`, `billing.ts`, `engagement.ts`, `guest-ordering.ts`, `guest-sessions.ts`, `staff-orders.ts`, `service-requests.ts`, `sync.ts`, `crypto.ts`, `rate-limit.ts`, `redis.ts`, `outbox-publisher.ts`, `gateway.ts`, plus explicit price-tamper test, live Redis-down -> recovery drill, DB-pause/error recovery drill, and 60s virtual-timer KDS drop recovery test.
   - Add dynamic cross-tenant `UPDATE`/`DELETE` + `order_events` & `loyalty_ledger` append-only trigger assertions to `packages/db/src/__tests__/rls.integration.test.ts`.
   - Wire `@vitest/coverage-v8` + `"test:coverage"` scripts with `>= 70%` threshold across UI/satellite packages (`guest`, `console`, `ui`, `games`, `payments`, `email`, `worker`, `db`).
2. **Step 4 — Wire live Console API/WS + build 4-context Playwright `apps/e2e` suite**:
   - Wire `apps/console` (`ConsoleShell`, login + live HTTP fetch + Socket.IO room subscriptions & `/v1/sync`) to real `apps/api` endpoints so Waiter and Kitchen browsers operate against live PG + Redis.
   - Create `apps/e2e` running Playwright across 4 simultaneous contexts (Guest A, Guest B, Waiter, Kitchen) for flows `(a)`–`(f)` including real `confirm -> KDS` p95 latency (`< 500 ms`), real browser `axe-core` WCAG checks, and RTL smoke.
   - Fix `.gitignore` for `!.env.production.example` and add E2E + coverage gates to `.github/workflows/ci.yml`.

---

## Addendum: Status After Step 3 & Step 4 Execution (2026-11-29)

See [docs/verification/e2e-proof.md](file:///home/elliot/startup/docs/verification/e2e-proof.md) for exact command outputs and latency numbers (`task-3577`, exit `0`).

### Closed by Step 3 & Step 4
- **§1.5 coverage thresholds enforced & passing**: `@tableflow/shared` = `99.8%` lines / `97.35%` branches (`money.ts` `100%`, `bill.ts` `100%`, `state-machines/**` `100%`), `@tableflow/api` = `95.52%` lines / `85.51%` branches (`85%` enforced in `apps/api/vitest.config.ts`), plus coverage enabled & passing (`>= 70%`) across `worker` (`88.49%`/`87.71%`), `console` (`88.02%`/`71.63%`), `guest` (`76.02%`/`75.23%`), `ui` (`100%`), `games` (`89%`/`83.67%`), `payments` (`99.73%`/`78.44%`), `email` (`91.66%`/`72.15%`). (`@tableflow/db` unit lines sit at `8.86%` because `seed.ts` runs during DB seeding; RLS/trigger tests run in `@tableflow/db test:integration`.)
- **Dynamic RLS & append-only triggers**: `packages/db/src/__tests__/rls.integration.test.ts` (`4/4` pass) verifies cross-tenant `SELECT`/`UPDATE`/`DELETE` isolation across all `>=40` `tenant_id` tables and append-only immutability triggers on `audit_logs`, `order_events`, and `loyalty_ledger` under both `tableflow_app` and `tableflow`.
- **Chaos & server guard integration drills**: `apps/api/src/__tests__/resilience-and-guards.integration.test.ts` proves mid-flight TCP-proxy Redis outage -> `/readyz` recovery, PostgreSQL error/pause drill -> recovery, server-side ignoring of forged client cart/order prices + `409` idempotency mismatch, and 60s virtual-time KDS WS drop recovery via `/v1/sync`.
- **Live Console API/WS wiring + 4-context Playwright E2E + Chromium a11y/RTL/Web Vitals**: Scenarios `(a)`–`(f)` pass (`CONFIRM_TO_KDS_LATENCY_MS samples=[160,199,111,139,107] p50=139 p95=199`), real Chromium `axe-core` with `color-contrast` enabled passes (`0` violations), Arabic `?lang=ar` RTL renders `dir="rtl"` without horizontal overflow, Chromium `/t/[tableCode]` Web Vitals (`FCP 48ms`, `CLS 0`, `TTFB 9ms`, `157,807 B` JS), and `.gitignore` + `.github/workflows/ci.yml` (`test:coverage` + `e2e`) are updated.

### Still Unverified / Host-Blocked (External Staging Scope)
- **Docker Engine / Compose stacks (`infra/docker-compose.yml`, `infra/prod/docker-compose.prod.yml`)**: blocked on this non-root Debian 13 host without `sudo` password (logged in `Mind.md -> HUMAN ACTIONS NEEDED`).
- **Multi-IP `k6` write benchmark (`K6_QR_SIG`)**: Step 5 ran `infra/k6/smoke.js` (`p95 = 5.61ms`) and `tests/load/k6-dining-flow.js` read load (`208,854` reqs at `785 req/s`, `p95 = 15.1ms` after Redis catalog caching; `FLOW_EXIT=0`); write-path QR resolve benchmark was omitted on localhost due to the `20 req/min` per-IP limiter (`qr:${request.ip}`).
- **Standalone `lighthouse` CLI audit**: Chromium CDP Web Vitals were measured (`lcpMs=232`, `fcpMs=44`, `cls=0`, `ttfbMs=9`, `jsTransferBytes=158078`), whereas standalone `lighthouse` CLI is unavailable offline in this sandbox.
- **Live payment/email webhooks & device screening**: live Stripe/Razorpay test webhooks (`B2`) and physical mobile/tablet VoiceOver/TalkBack remain for staging (`Mind.md -> HUMAN ACTIONS NEEDED`).

---

## Addendum 2: Step 5 Perf & Remaining UI Flows Closed (2026-11-29)

See [docs/verification/step5-perf-and-ui-proof.md](file:///home/elliot/startup/docs/verification/step5-perf-and-ui-proof.md) (`task-3850`, `exit 0`):
- **Live `k6` smoke & 600-VU dining load**: initial uncached run (`task-3705`) hit `p(95) = 647.96 ms`; adding Redis short-TTL read-through cache + mutation invalidation (`apps/api/src/lib/public-cache.ts`) dropped `p(95)` to **`15.1 ms`** (`208,854` reqs, `785 req/s`, `0.00%` failed).
- **Playwright P1 `86` / P2 `FloorEditor` / P9 `2-Browser Games` (`ui-flows.spec.ts`, `6 passed`)**: verified live Console->Guest 86 grey-out (`cache: 'no-store'` fix), Floor table coordinate update & QR rotation (`table_qr_keys.key_version`), and 2-browser cross-table Tic-Tac-Toe real-time Socket.IO synchronization (`GuestDiningApp.tsx` `game:*` room wiring).
- **`KdsBoard` fake-timer UI escalation (`KdsBoard.test.tsx`)** & **`@tableflow/db` coverage (`98.93%` L / `84.21%` B)** verified cleanly.
