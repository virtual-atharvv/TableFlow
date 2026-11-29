# Mind.md — TableFlow live state
_Last updated: 2026-11-29T13:26:00+05:30 · Agent/session: Adversarial-Verifier-01 · Step: Steps 1–4 Verification Complete_

## 0. TL;DR (3 lines max)
**STEPS 1–4 VERIFIED ON REAL STACK**: Native PG `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`), enforced §1.5 coverage (`shared 99.8% L / 97.35% B`, `money/bill/state-machines 100%`, `api 95.52% L / 85.51% B`), dynamic `>=40`-table RLS & 3 append-only triggers, Redis-down/DB-pause/60s-KDS drills, live Console API/WS wiring, and 4-context Playwright E2E (`confirm->KDS p95 = 199 ms`) all exit `0`.
**FIXED IN ADVERSARIAL RUN**: Resolved Socket.IO Redis adapter boot bug (`7aaf35b`), guest RTL `?lang=` fallback (`4ead51d`), Bearer-over-cookie auth precedence, infinite Guest WS reconnect loop, loopback cart offline abort, `4xx` payment idempotency rotation, paid bill-line filtering, outbox `50 ms` dispatch, and `.gitignore` tracking for `.env.production.example`.
**HONEST REMAINING GAPS (Step 5+ / Host)**: Docker Compose stacks blocked by missing `sudo` password (§9); `k6` load scripts (`infra/k6/smoke.js`, `tests/load/k6-dining-flow.js`), standalone `lighthouse` CLI, live Stripe/Razorpay webhooks, and physical VoiceOver/TalkBack remain unexecuted.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Env, Auth, Catalog, QR"]
    P0["P0: Redis/PG/Cov/RLS ✅\nDocker Compose sudo ⏸"]
    P1["P1: Seed/304/Admin API ✅\nBrowser 86 E2E pending ⏸"]
    P2["P2: 20-Scan/QR/Modes ✅\nFloor drag E2E pending ⏸"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS"]
    P3["P3: Guest E2E/Tamper/Vitals ✅\nLighthouse CLI pending ⏸"]
    P4["P4: Confirm 199ms p95 / E2E ✅"]
    P5["P5: KDS 60s Sync + E2E ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: CallWaiter Pulse E2E ✅"]
    P7["P7: 100% Money/Bill + Split E2E ✅"]
    P8["P8: Email/PDF/Worker/Close E2E ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch"]
    P9["P9: Games/WiFi/Loyalty API ✅\n2-Browser Game E2E ⏸"]
    P10["P10: 85.5% br / Chaos / Axe / RTL ✅\nLive k6 load pending ⏸"]
    P11["P11: CI E2E + .gitignore + 702ms ✅\nProd Compose rehearsal ⏸"]
  end

  P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11

  style P4 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P5 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P6 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P7 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P8 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P0 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P1 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P2 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P3 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P9 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P10 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P11 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
```

### Overall Progress Snapshot
```text
Adversarial Verification Steps 1-4:
  [✓] Step 1: Real Stack (Node 22 + PG 17.12 + Redis 7.4.2 + ALLOW_DEGRADED_REDIS=false + Adapter Proof) -> docs/verification/env-proof.md
  [✓] Step 2: Honest Gap Audit & Reopened Phase Ledger -> docs/verification/gap-report.md
  [✓] Step 3: §1.5 Coverage Enforced & Pass + Dynamic RLS/Triggers + Redis/DB/60s-KDS Chaos + Price-Tamper Tests
  [✓] Step 4: Live Console API/WS Wiring + 4-Context Playwright E2E + Chromium axe/RTL/Vitals + CI E2E + .gitignore -> docs/verification/e2e-proof.md
```

---

## 1. CURRENT STATE
- Active work: `Steps 1–4 Complete & Verified` (`P4`–`P8` verified `done`; `P0`–`P3`, `P9`–`P11` remain `in_progress` solely for explicit host/Step-5 items below).
- Clean verification pass (`task-3577`, exit `0`): `pnpm build` (`10/10`), `pnpm typecheck` (`17/17`), `pnpm lint` (`17/17`), `pnpm test:coverage --force` (`16/16` tasks passing enforced thresholds), `@tableflow/db test:integration` (`4/4`), `pnpm test:e2e` (`4/4` Playwright tests in `24.5s`).

---

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Honest Audit Status & Evidence |
|---|---|---|---|
| P0 — Foundation | in_progress | partial | `pnpm build/typecheck/lint`, live PG `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`), Socket.IO cross-instance adapter (`7aaf35b`), `shared` (`99.8% L / 97.35% B`), `api` (`95.52% L / 85.51% B`), `rls.integration.test.ts` (`>=40` tables + all 3 append-only triggers) & `.gitignore` tracking all **VERIFIED**; **remaining**: `docker compose` blocked on `sudo` (§9). |
| P1 — Catalog & Admin basics | in_progress | partial | 45-item seed, `< 120 KB gz` menu, ETag `304`, DST/overnight schedules, API WS `86` sync, Console Menu API wiring & allergen/catalog branch tests **VERIFIED**; **remaining**: standalone Playwright click test for Console `86` grey-out on Guest page. |
| P2 — Floor, Tables, QR, Sessions | in_progress | partial | 20-scan race -> 1 session, tamper QR `403`, QR rotation invalidation, join modes, SVG print sheet, idle expiry & Console Floor API/WS wiring **VERIFIED**; **remaining**: Playwright drag-move test in `FloorEditor` UI. |
| P3 — Guest menu, cart, ordering | in_progress | partial | 4-context Playwright `(a)` dual-phone shared cart -> order & `(b)` reject + alternatives, client price-tamper rejection (`resilience-and-guards`), Next `/t/[tableCode]` `52 kB / 157 kB First Load JS`, Chromium `FCP 48ms` / `CLS 0` / `TTFB 9ms` **VERIFIED**; **remaining**: standalone `lighthouse` CLI run. |
| P4 — Staff orders & table ops | **done** | **yes** | Console `/orders` live API/WS queue, double-confirm `[200, 409]`, reject + guest alternatives, RBAC void, transfer/merge & E2E **`confirm -> KDS p95 = 199 ms`** (`[160, 199, 111, 139, 107]`) **VERIFIED**. |
| P5 — Kitchen Display System | **done** | **yes** | Console `KdsBoard` live bump/serve E2E (`(a)`), routing/station isolation, device tokens & `60s` virtual WS drop recovery via `/v1/sync` (`resilience-and-guards.integration.test.ts`) **VERIFIED**. |
| P6 — Call waiter & live floor map | **done** | **yes** | Coalescing, `30s` cooldown, SLA escalation & Playwright `(c)` Guest Call Waiter -> pulsing SVG floor table (`data-pulse="true"`) -> Acknowledge -> Guest `"on the way"` banner **VERIFIED**. |
| P7 — Billing, split, tip, payments | **done** | **yes** | `100%` branch/line/fn/stmt on `money.ts` & `bill.ts`, `10k` `fast-check`, webhook dedupe/out-of-order, reconciler, refunds & Playwright `(d)` By-Item split + tips -> balance `0` close, `(e)` `payment.failed` retry keeping claims, `(f)` stale `409` recovery **VERIFIED** (mocked provider; live Stripe/Razorpay keys in §9). |
| P8 — Receipts & reviews | **done** | **yes** | EN/HI HTML + `%PDF-1.4` email (`packages/email`), `@tableflow/worker` (`88.49% L / 87.71% B`), bounce webhook, `/v1/r/:token` & Playwright `(d)` itemized receipt queued in PG (`receipts.status='queued'`) **VERIFIED**. |
| P9 — Wi-Fi, Rewards, Games | in_progress | partial | Game engines (`89% L / 83.67% B`, 200-run property) & `engagement.ts` (`96.37% L / 87.75% B`, Wi-Fi gate, loyalty ledger, WS game sync & 30s forfeit timeout) **VERIFIED**; **remaining**: 2-browser Playwright mini-game E2E test. |
| P10 — Admin completeness, reports, hardening | in_progress | partial | `api` `85.51%` branches (ci enforced), TCP-proxy Redis-down recovery drill, PostgreSQL outage drill, real Chromium `axe-core` (`color-contrast` enabled, 0 violations) & Arabic `?lang=ar` RTL (`scrollWidth <= clientWidth`) **VERIFIED**; **remaining**: live `k6` load runs (`infra/k6/smoke.js`, `tests/load/k6-dining-flow.js`). |
| P11 — Launch readiness | in_progress | partial | PG 17.12 backup/restore (`702 ms` RTO), runbooks, alerts, `.env.production.example` tracked (`.env` ignored) & `.github/workflows/ci.yml` `coverage` + `e2e` jobs **VERIFIED**; **remaining**: staging Docker compose rehearsal & physical VoiceOver/TalkBack (§9). |

---

## 3. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [x] **Money & Accounting**: `100%` branch coverage on `money.ts` & `bill.ts`, `10k` `fast-check` property runs, API webhook/reconciler, and 4-context Playwright split-by-item, `payment.failed` retry keeping claims, stale `409` recovery, and balance-`0` session close verified.
- [x] **Security**: `FORCE ROW LEVEL SECURITY` verified dynamically across all `>=40` tenant tables (`SELECT`/`UPDATE`/`DELETE`), append-only triggers proven on `audit_logs`, `order_events`, and `loyalty_ledger` (both `appPool` & `adminPool`), explicit client price-tampering rejection verified, and Bearer-over-cookie auth isolation fixed.
- [ ] **Reliability & Ops**: Backup/restore (`702 ms`), live Redis `ALLOW_DEGRADED_REDIS=false` pub/sub (`7aaf35b`), TCP-proxy Redis-down drill, DB outage drill, and 60s virtual-time KDS sync recovery pass; **pending**: live `k6` load execution & Docker Compose staging rehearsal (§9).
- [ ] **Quality & Accessibility**: Workspace `build`/`typecheck`/`lint`, strict package coverage gates (`shared 99.8%/97.35%`, `api 95.52%/85.51%`), real Chromium `axe-core` (`color-contrast` enabled, 0 violations), Arabic RTL DOM smoke, and Chromium Web Vitals (`FCP 48ms`, `CLS 0`, `157.8 KB` JS) pass; **remaining**: standalone `lighthouse` CLI + physical device screen-reader check (§9).
- [x] **Docs & Tracked Configs**: `.gitignore` tracks `.env.production.example` while ignoring `.env`; `docs/verification/{env-proof.md,gap-report.md,e2e-proof.md}` authored; CI updated with `test:coverage` + `e2e`.

---

## 4. NEXT ACTION
Execute **Step 5 (Performance, Load & Target-Host Staging)**:
1. Execute `k6 run infra/k6/smoke.js` and `k6 run tests/load/k6-dining-flow.js` against a clean API + PG + Redis instance and capture p95/p99 latency + error rates.
2. Run standalone `lighthouse` CLI audit against `next start` `/t/[tableCode]` (JS gzip <= 150 KB, LCP <= 2.0 s, CLS <= 0.1).
3. On a Docker-enabled host (or after running §9 `sudo apt-get install docker.io docker-compose-v2`), run `docker compose -f infra/docker-compose.yml up -d` and staging `infra/prod/docker-compose.prod.yml` smoke test with live sandbox provider keys.

---

## 5. DECISIONS (ADR-lite)
| ID | Date | Decision | Why | Alternatives rejected |
|---|---|---|---|---|
| D1 | 2026-11-28 | Enforce PostgreSQL RLS with `FORCE ROW LEVEL SECURITY` + non-superuser `tableflow_app` role and `set_config('app.tenant_id', ..., true)` inside transactions | Superusers and table owners bypass normal RLS; `set_config(..., is_local=true)` prevents pooled connection leakage | App-only `WHERE tenant_id = ?` filters; global `SET` |
| D2 | 2026-11-28 | Symlink `mind.md -> Mind.md` at repo root | `implementation.md` specifies `Mind.md` while user requested `mind.md`; symlink keeps a single authoritative file | Duplicate files (guaranteed drift) |
| D3 | 2026-11-28 | Use `jose` (HS256) + `@node-rs/argon2` (`m=65536, t=3, p=1`) + Node `crypto` AES-256-GCM/HMAC + RFC-6238 TOTP | Meets ASVS L2 & §12.2 parameters with zero custom crypto primitives | `bcrypt`/`scrypt` |
| D4 | 2026-11-28 | Support graceful Redis fallback (`ALLOW_DEGRADED_REDIS`) in `apps/api` and `apps/worker` | §14 requires REST to keep working if Redis is down, and some environments run single-instance degraded mode | Crashing boot unconditionally when Redis is degraded |
| D5 | 2026-11-28 | Commit refresh-token reuse family revocation before throwing `AppError` outside `withSystemDb` | Throwing inside `withSystemDb` triggers `ROLLBACK`, which would undo family revocation on reuse detection | Throwing inside transaction callback |
| D6 | 2026-11-29 | Add `scripts/with-local-stack.sh` running native PostgreSQL 17.12 (port `55432`) + native Redis 7.4.2 (port `6379`) with `ALLOW_DEGRADED_REDIS=false` | Host lacks Docker daemon (`sudo` blocked); native PG 17 + Redis 7.4.2 run real un-mocked integration/E2E tests locally | Mocking Redis/Postgres (forbidden by §1.7) |
| D7 | 2026-11-28 | Implement schedule window evaluation with `Intl.DateTimeFormat` (`formatToParts`) in `packages/shared/src/catalog.ts` | Zero extra dependencies, handles arbitrary IANA timezones, midnight-spanning windows, and DST transitions accurately | Moment/Luxon bundle bloat |
| D8 | 2026-11-28 | Lock `FOR UPDATE OF v` when reading left-joined `venues` + `venue_settings`, and neutralize CSV formula cells (`'=`/`+`/`-`/`@`) | PostgreSQL forbids `FOR UPDATE` on the nullable side of `LEFT JOIN`, and spreadsheets evaluate unescaped leading formula characters | Unqualified `FOR UPDATE`, unescaped raw strings in CSV |
| D9 | 2026-11-29 | Connect Socket.IO Redis adapter `pubClient`/`subClient` with `enableOfflineQueue: true` and explicit `await Promise.all([connect()])` before `io.adapter(...)` | `RedisManager`'s primary client uses `enableOfflineQueue: false`; duplicating it without `connect()` crashed adapter `psubscribe()` when live Redis ran (`7aaf35b`) | Unawaited `duplicate()` |
| D10 | 2026-11-29 | Give explicit `Authorization: Bearer` precedence over `tf_guest` cookie in `apps/api/src/plugins/auth.ts` | A multi-tab browser context visiting T01 then T02/T03 shared one cookie jar, causing Bearer calls on T02/T03 to be misattributed to T01 | Cookie-first resolution |
| D11 | 2026-11-29 | Key Guest Socket.IO `useEffect` on primitives (`guestToken`, `sessionId`, `venueId`), rotate `pendingPayIdemRef` on `4xx` intent failure, and filter `isPaid` lines cleanly | Object identity churn triggered infinite WS reconnect floods; fixed idempotency key blocked retry after `409` stale bill refresh; claimed paid lines failed `By Item` subsequent checkout | Object deps, static intent idempotency key |
| D12 | 2026-11-29 | Attempt live HTTP cart PUT before queuing offline mutations when `navigator.onLine` is `false`, and lower `OutboxPublisher` `pollIntervalMs` default to `50 ms` | Loopback-only NICs report `navigator.onLine === false` even when localhost API is up; `250 ms` outbox polling broke `< 500 ms` confirm->KDS p95 SLO | Skipping fetch on `navigator.onLine`, `250 ms` poll |

---

## 6. ASSUMPTIONS (made because the spec was silent)
- A1: Verification host runs Debian 13 (`trixie`), Node `v22.23.5` (via `nvm`), pnpm `9.15.4`, PostgreSQL `17.12`, Redis `7.4.2`, `k6 v2.4.0`, and Playwright browsers (`chromium-1255`, `firefox-1572`, `webkit-2388`). Docker Engine cannot be started without `sudo` password.
- A2: `tableflow_app` runtime DB role (`NOSUPERUSER NOBYPASSRLS`) is created during DB migration when privileged; tests use `DIRECT_DATABASE_URL` (`tableflow`) for setup/migrations and `DATABASE_URL` (`tableflow_app`) for runtime queries.
- A3: Integration tests archiving test tenants update `tenants.status = 'archived'` instead of hard-deleting `tenants`, preserving append-only `audit_logs` immutability triggers.

---

## 7. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | Medium | Docker Engine (`docker.io`) daemon absent on non-root host (`sudo` requires password) | `which docker` / `sudo -n true` | Host admin action logged in §9; local native stack via `with-local-stack.sh` |
| I2 | Medium | `k6` scripts (`infra/k6/smoke.js`, `tests/load/k6-dining-flow.js`) and standalone `lighthouse` CLI have not yet been executed live | `k6` idle on disk | Step 5 load & Lighthouse benchmark pass |
| I3 | Low | `@tableflow/db` unit coverage prints `8.86%` lines (because `seed.ts`/`demo-catalog-data.ts` execute during seeding rather than Vitest unit tests); `@tableflow/db` RLS integration runs via `test:integration` | `pnpm test:coverage` | Exclude `seed.ts` / `demo-catalog-data.ts` or measure seeded DB workflow separately |

---

## 8. BACKLOG (deferred work, each guarded by a feature flag)
- B1: `PrinterAdapter` hardware ESC/POS network socket implementation beyond interface (implemented cleanly behind adapter boundary).
- B2: Live Stripe/Razorpay API calls when keys are absent (guarded behind `PAYMENT_PROVIDER_DEFAULT=mock`, implemented in P7).

---

## 9. HUMAN ACTIONS NEEDED
- [ ] **Install & start Docker Engine + Compose** (requires `sudo` on this Debian 13 host):
  ```bash
  sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"
  # Re-login / newgrp docker, then verify:
  docker compose -f infra/docker-compose.yml up -d
  ```
- [ ] **Staging Compose rehearsal & external provider credentials**: populate `.env` from `.env.production.example` with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`, and VAPID keys, then deploy `infra/prod/docker-compose.prod.yml`.
- [ ] Configure `google_place_id` per pilot venue and run physical mobile/tablet VoiceOver/TalkBack screening.

---

## 10. API / EVENT / SCHEMA CHANGELOG
- `2026-11-28`: P0–P11 initial build commits (`919f32c` through `c647c52`).
- `2026-11-29`: Step 1 (`7aaf35b`) fixed live Socket.IO Redis adapter pub/sub & `RedisManager.checkHealth()`; added `redis-adapter.integration.test.ts`, `scripts/with-local-stack.sh`, and [docs/verification/env-proof.md](docs/verification/env-proof.md).
- `2026-11-29`: Step 2 (`f601ef3`) completed adversarial audit in [docs/verification/gap-report.md](docs/verification/gap-report.md) and reopened P0–P11.
- `2026-11-29`: Step 3 (`a1a9f36`, `4ead51d`, `3d83c87`) enforced strict §1.5 Vitest thresholds, closed `money.ts`/`bill.ts` to `100%` and `api` to `85.51%` branches, verified dynamic RLS across `>=40` tables + all 3 append-only triggers, and added Redis-down, DB-pause, price-tamper & 60s KDS WS recovery drills.
- `2026-11-29`: Step 4 wired live Console REST/Socket.IO handlers (`apps/console`), built 4-context Playwright suite (`apps/e2e`), fixed 6 live E2E bugs across `api`/`guest`/`shared`, tracked `.env.production.example` cleanly in `.gitignore`, added CI `e2e` + `test:coverage` gates, and recorded proof in [docs/verification/e2e-proof.md](docs/verification/e2e-proof.md).

---

## 11. TEST & PERF EVIDENCE
- **Clean Post-Edit Run (`task-3577`, exit `0`)**:
  - `pnpm build`: `10/10` (`@tableflow/guest` `/t/[tableCode]` `52 kB` / `157 kB` First Load JS; `@tableflow/console` main JS `116.30 kB` gzip).
  - `pnpm typecheck`: `17/17`; `pnpm lint`: `17/17`.
  - `@tableflow/shared`: `12` files, `45` tests (`10k` `bill` / `2k` `money` / `500` `deals` `fast-check`) — `99.8%` lines / `97.35%` branches / `100%` funcs; `money.ts` `100%`, `bill.ts` `100%`, `state-machines/**` `100%`.
  - `@tableflow/api`: `17` files, `47` tests (`unit` + real PG `17.12` + Redis `7.4.2`, `ALLOW_DEGRADED_REDIS=false`) — `95.52%` lines / `85.51%` branches / `99.2%` funcs.
  - `@tableflow/db`: `1` unit file (`4` tests, `8.86%` L / `76.47%` B) + `rls.integration.test.ts` (`4` tests passing on PG `17.12`).
  - **Console / Guest / Satellite packages**: `@tableflow/worker` (`5` tests, `88.49%` L / `87.71%` B), `@tableflow/console` (`11` tests, `88.02%` L / `71.63%` B), `@tableflow/guest` (`5` tests, `76.02%` L / `75.23%` B), `@tableflow/ui` (`3` tests, `100%`), `@tableflow/games` (`5` tests, `89%` L / `83.67%` B), `@tableflow/payments` (`4` tests, `99.73%` L / `78.44%` B), `@tableflow/email` (`5` tests, `91.66%` L / `72.15%` B).
  - **`@tableflow/e2e` (`pnpm test:e2e`, `4 passed` in `24.5s`)**: 4-context scenarios `(a)`–`(f)` pass with **`CONFIRM_TO_KDS_LATENCY_MS samples=[160,199,111,139,107] p50=139 p95=199`**, Chromium `axe-core` (`color-contrast` enabled) = `0` violations across Guest & Console, Arabic RTL (`?lang=ar`, `390x844`) = `dir="rtl"` & `scrollWidth <= clientWidth`, Chromium Web Vitals (`GUEST_PERF_METRICS {"ttfbMs":9,"domContentLoadedMs":39,"fcpMs":48,"cls":0,"jsTransferBytes":157807}`).
- **Backup & Restore Drill (`scripts/backup-restore-drill.sh`)**: Verified in Step 1 (`6,041,101 B` dump -> fresh DB restore -> `58` RLS policies + `3` triggers in **`702 ms`** RTO).

---

## 12. COMMANDS CHEATSHEET
```bash
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm build
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm typecheck
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm lint
NEXT_PUBLIC_API_URL=http://localhost:4000 VITE_API_URL=http://localhost:4000 ./scripts/with-local-stack.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm --filter @tableflow/db seed && ./node_modules/.bin/pnpm test:coverage --force && ./node_modules/.bin/pnpm --filter @tableflow/db test:integration && ./node_modules/.bin/pnpm test:e2e'
./scripts/with-local-stack.sh ./scripts/backup-restore-drill.sh
./scripts/with-local-stack.sh ./node_modules/.bin/pnpm --filter @tableflow/api openapi:export
```
