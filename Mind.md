# Mind.md — TableFlow live state
_Last updated: 2026-11-29T19:12:00+05:30 · Agent/session: Adversarial-Verifier-03 · Scope: Steps 1–4_

## 0. TL;DR (3 lines max)
**Verified on real native stack:** build/typecheck/lint (`100%`), root `pnpm test` (`0` unhandled errors after `OutboxPublisher.stop()` fix), enforced §1.5 coverage, `>=40`-table RLS, strict Redis adapter, 6-spec Playwright E2E (`p95=319 ms`), & backup/restore (`1300 ms`).
**Phase status:** **P1, P2, P4, P5, P6, P7, P8, P9 are `done` (VERIFIED)** with fresh post-edit outputs; **P0, P3, P10, P11 remain `in_progress`** for host-blocked Docker Compose, offline Lighthouse CLI, multi-IP k6/security scans, and live-credential staging rehearsal.
**Host blockers:** `docker` absent + `sudo` blocked (`no new privileges`); `lighthouse` CLI & Firefox user-namespace (`ENOSYS`) unavailable in container.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Env, Auth, Catalog, QR"]
    P0["P0: PG17/Redis/RLS/CI 🟡\nDocker Compose sudo ⏸"]
    P1["P1: Catalog/DST/86 ✅"]
    P2["P2: 20-Scan/Tamper/QR ✅"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS"]
    P3["P3: Cart/Tamper/LCP 308ms 🟡\nLighthouse CLI offline ⏸"]
    P4["P4: Confirm 319ms p95 / Race ✅"]
    P5["P5: KDS 60s Drop/Timers ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: Pulse 303ms/Section Auth ✅"]
    P7["P7: 100% Money/Race/Split ✅"]
    P8["P8: EN+HI Snapshots/PDF/Review ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch"]
    P9["P9: Games/Sync/Rewards ✅"]
    P10["P10: Cov/Axe/RTL/k6 Smoke 🟡\nMulti-IP k6 & ZAP/CodeQL ⏸"]
    P11["P11: Restore 1.3s/.env.prod 🟡\nStaging Compose & Keys ⏸"]
  end

  P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11

  style P0 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P1 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P2 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P3 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P4 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P5 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P6 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P7 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P8 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P9 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P10 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P11 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
```

### Overall Progress Snapshot (Steps 1–4)
```text
  [done*]   Step 1: Native PG 17.12 + Redis 7.4.2 (`ALLOW_DEGRADED_REDIS=false`), Chromium+WebKit, k6 v2.4.0, `/readyz`, `pnpm test` (`0`), full coverage (`0`), RLS (`4/4`) -> docs/verification/env-proof.md (*Docker Compose & Firefox sandbox blocked on host)
  [done]    Step 2: Honest phase & requirement ledger -> docs/verification/gap-report.md
  [done]    Step 3: Enforced §1.5 coverage thresholds + OutboxPublisher shutdown fix + section authZ + concurrent claim + EN/HI receipt snapshots
  [done]    Step 4: 4-context Playwright E2E (`6 passed in 40.6s`, confirm->KDS p95=319ms, call-waiter pulse=303ms) -> docs/verification/e2e-proof.md
```

---

## 1. CURRENT STATE
- Active scope completed: Steps 1–4 executed cleanly against live native PostgreSQL `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`).
- Fixes landed in this session:
  1. `OutboxPublisher.stop()` (`apps/api/src/realtime/outbox-publisher.ts`) now drains in-flight `flushOnce()` before `io.close()`/`closeAdapter()`, eliminating the `Unhandled Rejection: Error: Connection is closed.` failure in root `pnpm test`.
  2. P6 waiter section visibility & authorization (`apps/api/src/routes/service-requests.ts` + `service-requests.integration.test.ts`) enforces `memberships.section_ids` on `/v1/floor/live`, `/v1/service-requests`, `/ack`, and `/resolve` (`403 AUTH_FORBIDDEN` for out-of-section access; unassigned tables & manager view remain open).
  3. True `Promise.all` concurrent-claim race (`[200, 409]`) added to `billing.integration.test.ts`.
  4. EN/HI tax, service charge, rounding, and optional-field receipt snapshots added to `packages/email/src/receipt.test.ts`.
  5. Live Call-Waiter `Notify Server` -> Floor SVG `data-pulse="true"` latency check (`303 ms < 1000 ms`) added to `apps/e2e/src/multi-context.spec.ts`.

---

## 2. PHASE LEDGER

| Phase | Status | §18 exit met? | Honest Fresh-Session Evidence (2026-11-29) |
|---|---|---|---|
| **P0 — Foundation** | **in_progress** | partial | `pnpm build` (`10/10`), `typecheck` (`17/17`), `lint` (`17/17`), `pnpm test` (`16/16`, `0` unhandled errors), `test:coverage` (`shared 99.8/97.35`, `api 95.55/85.91`), `rls.integration.test.ts` (`4/4` across `>=40` tables + 3 append-only triggers), `redis-adapter.integration.test.ts` (`3/3`, `ALLOW_DEGRADED_REDIS=false`), `/readyz` `200` **VERIFIED**; **remaining**: `docker compose` (`sudo` blocked) & remote CI run (§9). |
| **P1 — Catalog & Admin basics** | **done** | **yes** | `catalog.integration.test.ts` (`2/2`: 45-item menu `< 120 KB gz`, ETag `304`, CRUD, 86 outbox WS), `catalog.test.ts` (`5/5` DST/overnight/fallback/allergens), and `ui-flows.spec.ts` (live Admin 86 -> Guest `'Sold out'` -> Restore) **VERIFIED**. |
| **P2 — Floor, Tables, QR, Sessions** | **done** | **yes** | `qr-sessions.integration.test.ts` (`3/3`: SVG QR sheet, tampered QR `403`, rotated QR `403`, `20`-parallel-scan race -> `1` active session, join modes, idle expiry) and `ui-flows.spec.ts` (`FloorEditor` `T12` nudge + `T18` QR rotation) **VERIFIED**. |
| **P3 — Guest menu, cart, ordering** | **in_progress** | partial | `multi-context.spec.ts` (dual-phone shared cart -> order), `guest-ordering.integration.test.ts` (`2/2`), `resilience-and-guards.integration.test.ts` (price-tamper + idempotency `409`), `/t/[tableCode]` `52.2 kB / 158 kB` First Load JS, Chromium Web Vitals (`lcpMs=308`, `cls=0`, `158078 B` JS) **VERIFIED**; **remaining**: standalone `lighthouse` CLI audit offline (§9). |
| **P4 — Staff orders & table ops** | **done** | **yes** | `multi-context.spec.ts` **`CONFIRM_TO_KDS_LATENCY_MS samples=[280,214,319,260,268] p50=268 p95=319`** (`< 500 ms`) & `(b)` reject + alternatives UI, plus `staff-orders.integration.test.ts` (`2/2`: concurrent `[200, 409]` confirm race, `<500ms` fire, RBAC void, transfer/merge) **VERIFIED**. |
| **P5 — Kitchen Display System** | **done** | **yes** | `resilience-and-guards.integration.test.ts` (`60s` drop + `/v1/sync`), `kds.integration.test.ts` (`1/1`), `kds.test.ts` + `KdsBoard.test.tsx` (fake timers + allergy banner), and `multi-context.spec.ts` `(a)` (guest -> KDS bump/serve -> guest `'Served'`) **VERIFIED**. |
| **P6 — Call waiter & live floor map** | **done** | **yes** | `multi-context.spec.ts` `(c)` **`CALL_WAITER_PULSE_LATENCY_MS=303`** (`< 1000 ms`) + Ack -> `'on the way'`, plus `service-requests.integration.test.ts` (`2/2`: coalescing, `30s` cooldown `429`, SLA escalation, AND `section_ids` visibility + `403` ack/resolve authorization) **VERIFIED**. |
| **P7 — Billing, split, tip, payments** | **done** | **yes** | `bill.test.ts` (`10,000` golden fuzz inputs, `100%` branch on `money.ts` & `bill.ts`), `billing.integration.test.ts` (`4/4`: `Promise.all` concurrent-claim race `[200, 409]`, stale `409`, webhook replay/out-of-order, Stripe/Razorpay HMAC, `reconcileStalePendingPayments`, refunds/voids), and `multi-context.spec.ts` `(d)-(f)` **VERIFIED** (mocked provider; live keys in §9). |
| **P8 — Receipts & reviews** | **done** | **yes** | `packages/email/src/receipt.test.ts` (`3/3` with EN/HI & tax/service-charge/rounding snapshots) and `receipts-reviews.integration.test.ts` (`1/1`: Hindi HTML + `%PDF-1.4`, bounce webhook, resend, non-gated Google link, `<=3` star manager alert) **VERIFIED**. |
| **P9 — Wi-Fi, Rewards, Games** | **done** | **yes** | `packages/games` (`5/5` determinism property tests), `engagement.integration.test.ts` (`2/2`: Wi-Fi gate, `/v1/sync` game reconnect, reward bill discount), `receipts-reviews.integration.test.ts` (idempotent review points), and `ui-flows.spec.ts` (2-browser Tic-Tac-Toe WS sync) **VERIFIED**. |
| **P10 — Admin completeness, reports, hardening** | **in_progress** | partial | Enforced §1.5 coverage, chaos drills, Chromium `axe-core` (`0` violations), Arabic RTL, and `k6 smoke.js` (`150` reqs, `p95=7.21ms`, `0%` err) **VERIFIED**; **remaining**: distributed multi-IP `k6` write/soak load (`K6_QR_SIG`), standalone `lighthouse` CLI, and CI security scanners (`CodeQL`/`Semgrep`/`ZAP`) (§9). |
| **P11 — Launch readiness** | **in_progress** | partial | `backup-restore-drill.sh` (`1300 ms` RTO), `.env.production.example` tracked, runbooks, alerts, & CI workflow **VERIFIED**; **remaining**: staging Docker Compose rehearsal with live credentials & physical screen-reader QA (§9). |

---

## 3. NEXT ACTION
On a host with Docker Engine and network access (or GitHub Actions runner):
1. Run `sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 && sudo systemctl enable --now docker && docker compose -f infra/docker-compose.yml up -d`, then run `pnpm db:migrate && pnpm --filter @tableflow/db seed && ALLOW_DEGRADED_REDIS=false pnpm test && pnpm test:coverage --force && pnpm --filter @tableflow/db test:integration && pnpm test:e2e`.
2. Run standalone `lighthouse http://localhost:3000/t/T01?... --preset=perf --throttling-method=simulate` and distributed multi-IP `k6 run tests/load/k6-dining-flow.js` (with `K6_QR_SIG`), plus CI `CodeQL`/`Semgrep`/`ZAP` and staging `infra/prod/docker-compose.prod.yml` with sandbox Stripe/Razorpay/Resend keys; then record outputs in `docs/verification/gap-report.md` and close P0, P3, P10, P11.

---

## 4. DECISIONS (ADR-lite)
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
| D13 | 2026-11-29 | Cache public venue/menu snapshots in Redis (`3s` TTL + atomic `DEL`/`INCR` invalidation on catalog & ops mutations) with `cache: 'no-store'` guest WS refetches | Uncached 10-query catalog loads hit `647.96 ms` p95 at 600 VUs; Redis read-through cut p95 to `15.1 ms` while browser `no-store` keeps instant 86 propagation intact | Uncached PostgreSQL scans; long-TTL cache without invalidation |
| D14 | 2026-11-29 | Join `game:${roomId}` rooms and subscribe to `game.lobby` / `game.state` / `game.finished` in `GuestDiningApp.tsx` | Multi-player cross-table game rooms were updating only the moving client's HTTP response without pushing board updates to the opponent's screen | Manual browser polling |
| D15 | 2026-11-29 | Treat only freshly executed command outputs as verification proof | Historical docs and commits do not replace fresh verification | Trusting unverified historical claims |
| D16 | 2026-11-29 | Drain in-flight `OutboxPublisher.flushOnce()` inside `OutboxPublisher.stop()` before `io.close()` / `closeAdapter()` | Unawaited 50ms interval ticks raced with `pubClient.quit()` during teardown and triggered `Unhandled Rejection: Error: Connection is closed.` in `pnpm test` | Swallowing ioredis errors globally |
| D17 | 2026-11-29 | Enforce waiter `memberships.section_ids` authorization in `service-requests.ts` when non-empty (keeping unassigned tables & manager/owner unrestricted) | Satisfies §8 F7 section visibility & API authorization without breaking seeded empty-`section_ids` workflows or altering JWT token shape | Mutating JWT actor schema |

---

## 5. ASSUMPTIONS (made because the spec was silent)
- A1: Verification host runs Debian 13 (`trixie`), Node `v22.23.5` (via `nvm`), pnpm `9.15.4`, PostgreSQL `17.12`, Redis `7.4.2`, `k6 v2.4.0`, and cached Playwright browsers (`chromium 159.0.8154.6`, `webkit 27.2`, `firefox 1572`). Docker Engine cannot be installed/started without `sudo` (blocked by `no new privileges`).
- A2: `tableflow_app` runtime DB role (`NOSUPERUSER NOBYPASSRLS`) is created during DB migration when privileged; tests use `DIRECT_DATABASE_URL` (`tableflow`) for setup/migrations and `DATABASE_URL` (`tableflow_app`) for runtime queries.
- A3: Integration tests archiving test tenants update `tenants.status = 'archived'` instead of hard-deleting `tenants`, preserving append-only `audit_logs` immutability triggers.

---

## 6. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | Medium | Docker Engine (`docker.io`) daemon absent on non-root sandbox (`sudo` blocked by `no new privileges`) | `which docker` / `sudo -n true` | Host admin action logged in §8; local native stack via `with-local-stack.sh` |
| I2 | Low | Standalone `lighthouse` CLI absent offline; Firefox headless launch blocked by container `CanCreateUserNamespace() clone() failure: ENOSYS`; multi-IP `k6` write load untested on single IP | `which lighthouse` / Playwright `firefox.launch()` | Run on networked CI/staging runner per §3 & §8 |

---

## 7. BACKLOG (deferred work, each guarded by a feature flag)
- B1: `PrinterAdapter` hardware ESC/POS network socket implementation beyond interface (implemented cleanly behind adapter boundary).
- B2: Live Stripe/Razorpay API calls when keys are absent (guarded behind `PAYMENT_PROVIDER_DEFAULT=mock`, implemented in P7).

---

## 8. HUMAN ACTIONS NEEDED
- [ ] **Install & start Docker Engine + Compose** (requires host root/`sudo` outside sandbox):
  ```bash
  sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"
  # Re-login / newgrp docker, then verify:
  docker compose -f infra/docker-compose.yml up -d
  ```
- [ ] **Run networked browser install / Firefox E2E / Lighthouse / security scanners in CI or un-sandboxed host**:
  ```bash
  pnpm --filter @tableflow/e2e exec playwright install chromium firefox webkit
  npx lighthouse http://localhost:3000/t/T01 --preset=perf --throttling-method=simulate
  ```
- [ ] **Staging Compose rehearsal & external provider credentials**: populate `.env` from `.env.production.example` with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`, and VAPID keys, then deploy `infra/prod/docker-compose.prod.yml`.
- [ ] **Open-source licensing & device QA**: add root `LICENSE` file if releasing publicly, configure `google_place_id` per pilot venue, run multi-IP `k6` write/soak load (`K6_QR_SIG`), and screen physical VoiceOver/TalkBack devices.

---

## 9. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [x] **Money & Accounting**: `100%` branch coverage on `money.ts` & `bill.ts`, `10,000` `fast-check` cases, `Promise.all` concurrent-claim race `[200, 409]`, webhook replay/out-of-order + HMAC + reconciler, and 4-context Playwright split-by-item, `payment.failed` retry, stale `409` recovery, and balance-`0` session close verified.
- [x] **Security**: `FORCE ROW LEVEL SECURITY` verified across all `>=40` tenant tables (`SELECT`/`UPDATE`/`DELETE`/`INSERT`), append-only triggers proven on `audit_logs`, `order_events`, and `loyalty_ledger` (both `appPool` & `adminPool`), price-tampering rejection, and P6 waiter `section_ids` authorization verified.
- [ ] **Reliability & Ops**: Backup/restore (`1300 ms` RTO), live Redis `ALLOW_DEGRADED_REDIS=false` pub/sub, Redis-down & DB-pause drills, `60s` KDS sync recovery, `k6` smoke (`p95=7.21ms`) pass; **pending**: Docker Compose staging rehearsal, multi-IP `k6` write/soak run (§8).
- [ ] **Quality & Accessibility**: Workspace `build`/`typecheck`/`lint`/`pnpm test` (`0`), strict §1.5 coverage gates, `6`-spec Playwright E2E (`confirm->KDS p95=319ms`, `call-waiter pulse=303ms`), `KdsBoard` fake timers, Chromium `axe-core` (`0` violations), Arabic RTL, EN/HI receipt snapshots, and Chromium Web Vitals (`LCP 308ms`, `CLS 0`) pass; **remaining**: standalone `lighthouse` CLI + Firefox user-namespace + physical SR QA (§8).
- [x] **Docs & Tracked Configs**: `.gitignore` tracks `.env.production.example` while ignoring `.env`; `docs/verification/{env-proof.md,gap-report.md,e2e-proof.md,step5-perf-and-ui-proof.md}` updated with fresh observed command outputs.

---

## 10. API / EVENT / SCHEMA CHANGELOG
- `2026-11-28`: P0–P11 initial build commits (`919f32c` through `c647c52`).
- `2026-11-29`: Step 1–5 (`7aaf35b` through `d214e9a`) added local PG/Redis stack runner, Redis adapter fixes, gap report, enforced §1.5 thresholds, live Console wiring, 4-context Playwright E2E, Redis catalog cache, and UI flow specs.
- `2026-11-29`: Adversarial verification session fixed `OutboxPublisher.stop()` teardown race (`pnpm test` exit `0`), enforced P6 waiter `section_ids` visibility & `403` authZ, added `Promise.all` concurrent-claim race (`[200, 409]`), added EN/HI tax/service-charge/rounding receipt snapshots, added live Call-Waiter `303 ms` floor-pulse latency check, and updated [gap-report.md](docs/verification/gap-report.md), [env-proof.md](docs/verification/env-proof.md), and [e2e-proof.md](docs/verification/e2e-proof.md).

---

## 11. TEST & PERF EVIDENCE (2026-11-29 19:10 IST)
- `pnpm build` (`10/10`), `pnpm typecheck` (`17/17`), `pnpm lint` (`17/17`), `pnpm test` (`16/16`, `@tableflow/api` `18/18` files / `50/50` tests, `0` unhandled rejections) — all exit `0`.
- `pnpm test:coverage --force` (exit `0`, `16/16`):
  - `@tableflow/shared`: `12` files / `45` tests — `99.8%` lines / `97.35%` branches / `100%` funcs (`money.ts`, `bill.ts`, `state-machines/**` `100%`; `10,000 golden fuzz inputs`).
  - `@tableflow/api`: `18` files / `50` tests (`ALLOW_DEGRADED_REDIS=false`) — `95.55%` lines / `85.91%` branches / `99.23%` funcs.
  - `@tableflow/db`: `1` unit file (`5` tests, `98.93%` L / `84.21%` B / `85.71%` F) + `rls.integration.test.ts` (`4/4` in `175ms`).
  - `@tableflow/worker` (`5` tests, `88.49%` L / `87.71%` B), `@tableflow/console` (`12` tests, `88.1%` L / `72.21%` B), `@tableflow/guest` (`7` tests, `75.76%` L / `75.65%` B), `@tableflow/ui` (`3` tests, `100%`), `@tableflow/games` (`5` tests, `88.65%` L / `83.07%` B), `@tableflow/payments` (`4` tests, `99.73%` L / `78.44%` B), `@tableflow/email` (`6` tests, `93.22%` L / `92.55%` B).
- `pnpm test:e2e` (exit `0`, `6 passed in 40.6s`):
  - `CONFIRM_TO_KDS_LATENCY_MS samples=[280,214,319,260,268] p50=268 p95=319` (`< 500 ms`).
  - `CALL_WAITER_PULSE_LATENCY_MS=303` (`< 1000 ms`).
  - `GUEST_PERF_METRICS {"ttfbMs":15,"domContentLoadedMs":46,"fcpMs":68,"lcpMs":308,"cls":0,"jsTransferBytes":158078}`.
- `redis-adapter.integration.test.ts`: `3/3` (`489ms`, `ALLOW_DEGRADED_REDIS=false`).
- `curl /readyz`: `{"status":"ready","checks":{"postgres":"up","redis":"up"}}`.
- `k6 run infra/k6/smoke.js`: `150/150` (`0.00%` failed, `p95=7.21ms`).
- `./scripts/backup-restore-drill.sh`: `18,088,837 bytes`, `58` RLS policies, `3` append-only triggers, `1300 ms` RTO.

---

## 12. COMMANDS CHEATSHEET
```bash
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm build
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm typecheck
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm lint
NEXT_PUBLIC_API_URL=http://localhost:4000 VITE_API_URL=http://localhost:4000 ./scripts/with-local-stack.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm --filter @tableflow/db seed && ./node_modules/.bin/pnpm test && ./node_modules/.bin/pnpm test:coverage --force && ./node_modules/.bin/pnpm --filter @tableflow/db test:integration && ./node_modules/.bin/pnpm test:e2e'
./scripts/with-local-stack.sh ./scripts/backup-restore-drill.sh
```
