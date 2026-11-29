# Mind.md — TableFlow live state
_Last updated: 2026-11-29T18:28:06+05:30 · Agent/session: Adversarial-Verifier-02 · Scope: Steps 1–4 only_

## 0. TL;DR (3 lines max)
**Fresh evidence only:** native strict-Redis adapter, build/unit/coverage, and 4-context E2E passed; see `docs/verification/gap-report.md` (E3–E7).
**All P0–P11 are reopened.** Previous completion claims mixed inherited evidence with unexecuted criteria; only the new gap report defines VERIFIED status.
**Host blockers:** Docker install exits `1` under no-new-privileges; browser install exits `1` (`EAI_AGAIN cdn.playwright.dev`).

---

## PROJECT PROGRESS GRAPH

> **Superseded status:** the inherited graph below is historical context only and is not verification evidence. The current adversarial ledger is §2 and `docs/verification/gap-report.md`; every phase is reopened/in progress.

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Env, Auth, Catalog, QR"]
    P0["P0: Redis/PG/Cov/RLS ✅\nDocker Compose sudo ⏸"]
    P1["P1: Catalog/86 Live E2E ✅"]
    P2["P2: 20-Scan/Floor/QR E2E ✅"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS"]
    P3["P3: Guest E2E/Tamper/LCP 232ms ✅\nLighthouse CLI offline ⏸"]
    P4["P4: Confirm 207ms p95 / E2E ✅"]
    P5["P5: KDS 60s Sync/Timers/E2E ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: CallWaiter Pulse E2E ✅"]
    P7["P7: 100% Money/Bill + Split E2E ✅"]
    P8["P8: Email/PDF/Worker/Close E2E ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch"]
    P9["P9: 2-Browser Game WS E2E ✅"]
    P10["P10: k6 600VU 15.1ms / Chaos / Axe ✅\nMulti-IP write k6 ⏸"]
    P11["P11: CI E2E + .gitignore + 702ms ✅\nProd Compose rehearsal ⏸"]
  end

  P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11

  style P0 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P1 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P2 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P3 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P4 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P5 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P6 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P7 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P8 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P9 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P10 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P11 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
```

### Overall Progress Snapshot
```text
Adversarial Verification Steps 1-4 (fresh evidence only):
  [partial] Step 1: native PostgreSQL 17.12 + Redis 7.4.2 strict adapter proof; Docker Compose blocked -> docs/verification/env-proof.md
  [done]    Step 2: honest phase ledger -> docs/verification/gap-report.md
  [done]    Step 3: enforced §1.5 coverage thresholds pass -> docs/verification/gap-report.md
  [done]    Step 4: four-context Chromium E2E, axe/RTL/Vitals; p95 184 ms -> docs/verification/e2e-proof.md
```

---

## 1. CURRENT STATE
- Active work: Steps 1–4 completed as an adversarial audit; **P0–P11 are all in progress** until every §18 condition has fresh evidence.
- Fresh evidence: E3 strict adapter `3/3`; E4 build `10/10`, typecheck/lint `17/17`, unit `16/16`; E5 coverage shared `99.8/97.35`, API `95.56/85.88`; E6 Playwright `6/6` in `28.9s`, p95 `184 ms`.

---

## 2. PHASE LEDGER

### Current adversarial ledger (2026-11-29)

| Phase | Current status | §18 exit complete? | Fresh-session verdict |
|---|---|---|---|
| P0 | in_progress | no | Docker Compose and fresh RLS/CI proof missing. |
| P1 | in_progress | no | Seed/86 evidence exists; menu-size and DST proof missing. |
| P2 | in_progress | no | QR tamper/20-scan/print proof missing. |
| P3 | in_progress | no | E2E cart works; price-tamper/idempotency/Lighthouse proof missing. |
| P4 | in_progress | no | p95 `184 ms`/rejection work; double-confirm proof missing. |
| P5 | in_progress | no | Served E2E works; 60s loss/threshold proof missing. |
| P6 | in_progress | no | UI pulse works; p95/duplicate/authz proof missing. |
| P7 | in_progress | no | 10k property and E2E bill flow work; replay/out-of-order/reconciler proof missing. |
| P8 | in_progress | no | receipt queued works; snapshot/resend/review proof missing. |
| P9 | in_progress | no | game unit/sync work; reconnect/grants/redemption proof missing. |
| P10 | in_progress | no | coverage/axe/RTL work; k6/security/Lighthouse/NFR proof missing. |
| P11 | in_progress | no | production example tracked; staging Compose and sandbox-provider rehearsal missing. |

> The inherited table below is archived evidence, superseded by this table and `docs/verification/gap-report.md`. It must not be used to claim a completed phase.

| Phase | Status | Exit criteria met? | Honest Audit Status & Evidence |
|---|---|---|---|
| P0 — Foundation | in_progress | partial | `pnpm build/typecheck/lint`, live PG `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`), Socket.IO cross-instance adapter (`7aaf35b`), `shared` (`99.8% L / 97.35% B`), `api` (`95.56% L / 85.88% B`), `db` (`98.93% L / 84.21% B` unit + `4/4` `rls.integration.test.ts` across `>=40` tables + all 3 append-only triggers) & `.gitignore` tracking all **VERIFIED**; **remaining**: `docker compose` blocked on `sudo` (§9). |
| P1 — Catalog & Admin basics | **done** | **yes** | 45-item seed, `< 120 KB gz` menu, ETag `304`, DST/overnight schedules, Redis public cache + eager invalidation (`public-cache.ts`), API WS `86` sync, Console Menu API wiring & Playwright live `Admin 86` -> Guest `'Sold out'` -> Restore `'Select'` (`ui-flows.spec.ts`) **VERIFIED**. |
| P2 — Floor, Tables, QR, Sessions | **done** | **yes** | 20-scan race -> 1 session, tamper QR `403`, QR rotation invalidation, join modes, SVG print sheet, idle expiry, Console Floor API/WS wiring & Playwright `FloorEditor` nudge `T12` + `Rotate QR Key` on `T18` (`ui-flows.spec.ts`) **VERIFIED**. |
| P3 — Guest menu, cart, ordering | in_progress | partial | 4-context Playwright `(a)` dual-phone shared cart -> order & `(b)` reject + alternatives, client price-tamper rejection, Next `/t/[tableCode]` `52 kB / 157 kB First Load JS`, Chromium Web Vitals (`TTFB 9ms`, `FCP 44ms`, **`LCP 232ms`**, `CLS 0`, `158,078 B` JS) **VERIFIED**; **remaining**: standalone `lighthouse` CLI binary unavailable offline. |
| P4 — Staff orders & table ops | **done** | **yes** | Console `/orders` live API/WS queue, double-confirm `[200, 409]`, reject + guest alternatives, RBAC void, transfer/merge & E2E **`confirm -> KDS p95 = 207 ms`** (`[207, 179, 147, 110, 105]`) **VERIFIED**. |
| P5 — Kitchen Display System | **done** | **yes** | Console `KdsBoard` live bump/serve E2E (`(a)`), routing/station isolation, device tokens, `60s` virtual WS drop recovery via `/v1/sync` (`resilience-and-guards`), & `vi.useFakeTimers()` UI alert escalation + allergy banner (`KdsBoard.test.tsx`) **VERIFIED**. |
| P6 — Call waiter & live floor map | **done** | **yes** | Coalescing, `30s` cooldown, SLA escalation & Playwright `(c)` Guest Call Waiter -> pulsing SVG floor table (`data-pulse="true"`) -> Acknowledge -> Guest `"on the way"` banner **VERIFIED**. |
| P7 — Billing, split, tip, payments | **done** | **yes** | `100%` branch/line/fn/stmt on `money.ts` & `bill.ts`, `10k` `fast-check`, webhook dedupe/out-of-order, reconciler, refunds & Playwright `(d)` By-Item split + tips -> balance `0` close, `(e)` `payment.failed` retry keeping claims, `(f)` stale `409` recovery **VERIFIED** (mocked provider; live Stripe/Razorpay keys in §9). |
| P8 — Receipts & reviews | **done** | **yes** | EN/HI HTML + `%PDF-1.4` email (`packages/email`), `@tableflow/worker` (`88.49% L / 87.71% B`), bounce webhook, `/v1/r/:token` & Playwright `(d)` itemized receipt queued in PG (`receipts.status='queued'`) **VERIFIED**. |
| P9 — Wi-Fi, Rewards, Games | **done** | **yes** | Game engines (`88.48% L`), `engagement.ts` (`96.37% L`, Wi-Fi gate, loyalty ledger, 30s forfeit timeout), `GuestDiningApp.tsx` `game:*` room sync & Playwright 2-browser cross-table Tic-Tac-Toe E2E (`ui-flows.spec.ts`) **VERIFIED**. |
| P10 — Admin completeness, reports, hardening | in_progress | partial | `api` `85.88%` branches, chaos drills, Chromium `axe-core` contrast (`0` violations), Arabic RTL, `k6` `smoke.js` (`p95 = 5.61 ms`) & `k6-dining-flow.js` (`208,854` reads @ `600 VUs`, **`p95 = 15.1 ms`**, `0%` err) **VERIFIED**; **remaining**: distributed multi-IP `k6` write load (`K6_QR_SIG` triggers localhost `20/min` `qr:` limiter). |
| P11 — Launch readiness | in_progress | partial | PG 17.12 backup/restore (`702 ms` RTO), runbooks, alerts, `.env.production.example` tracked, `.github/workflows/ci.yml` `coverage` + `e2e`, SVG brand logo + open-source [README.md](file:///home/elliot/startup/README.md) + [CONTRIBUTING.md](file:///home/elliot/startup/CONTRIBUTING.md) **VERIFIED**; **remaining**: staging Docker compose rehearsal with live keys & physical screen readers (§9). |

---

## 3. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST

> **Fresh-session sign-off:** no inherited `[x]` below is accepted as current sign-off. The current audit leaves the reliability, security, quality, ops, and money items open as recorded in `docs/verification/gap-report.md`.
- [x] **Money & Accounting**: `100%` branch coverage on `money.ts` & `bill.ts`, `10k` `fast-check` property runs, API webhook/reconciler, and 4-context Playwright split-by-item, `payment.failed` retry keeping claims, stale `409` recovery, and balance-`0` session close verified.
- [x] **Security**: `FORCE ROW LEVEL SECURITY` verified dynamically across all `>=40` tenant tables (`SELECT`/`UPDATE`/`DELETE`), append-only triggers proven on `audit_logs`, `order_events`, and `loyalty_ledger` (both `appPool` & `adminPool`), explicit client price-tampering rejection verified, and Bearer-over-cookie auth isolation fixed.
- [ ] **Reliability & Ops**: Backup/restore (`702 ms`), live Redis `ALLOW_DEGRADED_REDIS=false` pub/sub (`7aaf35b`), TCP-proxy Redis-down drill, DB outage drill, `60s` virtual KDS sync recovery, `k6` smoke (`p95=5.61ms`) & `k6` 600-VU read load (`p95=15.1ms`, `785/s`) pass; **pending**: multi-IP write load & Docker Compose staging rehearsal (§9).
- [ ] **Quality & Accessibility**: Workspace `build`/`typecheck`/`lint`, strict package coverage gates (`shared 99.8%/97.35%`, `api 95.56%/85.88%`, `db 98.93%/84.21%`), `6`-spec Playwright E2E, `KdsBoard` fake timers, Chromium `axe-core` contrast (`0` violations), Arabic RTL DOM smoke, and Chromium Web Vitals (`LCP 232ms`, `FCP 44ms`, `CLS 0`, `158 KB` JS) pass; **remaining**: standalone `lighthouse` CLI + physical device screen-reader check (§9).
- [x] **Docs & Tracked Configs**: `.gitignore` tracks `.env.production.example` while ignoring `.env`; `docs/verification/{env-proof.md,gap-report.md,e2e-proof.md,step5-perf-and-ui-proof.md}`, open-source `README.md` + `CONTRIBUTING.md` + SVG logo + GitHub templates authored; CI runs `test:coverage` + `e2e`.

---

## 4. NEXT ACTION
On a host with Docker and network egress, run this first, capture the exact output in `docs/verification/env-proof.md`, then update the P0 row only if it exits zero:
```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2
sudo systemctl enable --now docker
docker compose -f infra/docker-compose.yml up -d
docker compose -f infra/docker-compose.yml ps
```
Then run the named RLS, chaos, race, webhook/reconciliation, Lighthouse, security, and staging commands from `docs/verification/gap-report.md`; do not mark a phase done from code inspection.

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
| D13 | 2026-11-29 | Cache public venue/menu snapshots in Redis (`3s` TTL + atomic `DEL`/`INCR` invalidation on catalog & ops mutations) with `cache: 'no-store'` guest WS refetches | Uncached 10-query catalog loads hit `647.96 ms` p95 at 600 VUs; Redis read-through cut p95 to `15.1 ms` while browser `no-store` keeps instant 86 propagation intact | Uncached PostgreSQL scans; long-TTL cache without invalidation |
| D14 | 2026-11-29 | Join `game:${roomId}` rooms and subscribe to `game.lobby` / `game.state` / `game.finished` in `GuestDiningApp.tsx` | Multi-player cross-table game rooms were updating only the moving client's HTTP response without pushing board updates to the opponent's screen | Manual browser polling |
| D15 | 2026-11-29 | Treat only evidence freshly executed by the adversarial verifier as phase proof; reopen P0–P11 | Historical docs and commits do not establish that an exit criterion ran on this machine/session | Trusting prior Mind.md completion claims |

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
| I2 | Low | Standalone `lighthouse` CLI not installed offline in sandbox & multi-IP `k6` write load (`K6_QR_SIG`) untested on localhost due to `20/min` IP rate limit | `which lighthouse` | Run on networked CI/staging runner per Next Action §4 |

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
- [ ] **Provide a networked browser-install host or writable Playwright cache**: this host's default cache is read-only (`EROFS …/.cache/ms-playwright/__dirlock`) and `PLAYWRIGHT_BROWSERS_PATH=<workspace>` cannot resolve `cdn.playwright.dev` (`EAI_AGAIN`). Run `pnpm --filter @tableflow/e2e exec playwright install chromium firefox webkit` where CDN access is available.
- [ ] **Staging Compose rehearsal & external provider credentials**: populate `.env` from `.env.production.example` with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`, and VAPID keys, then deploy `infra/prod/docker-compose.prod.yml`.
- [ ] **Open-source licensing & device QA**: add root `LICENSE` file if releasing publicly, configure `google_place_id` per pilot venue, run standalone `lighthouse` CLI + multi-IP `k6` write run, and screen physical VoiceOver/TalkBack devices.

---

## 10. API / EVENT / SCHEMA CHANGELOG
- `2026-11-28`: P0–P11 initial build commits (`919f32c` through `c647c52`).
- `2026-11-29`: Step 1 (`7aaf35b`) fixed live Socket.IO Redis adapter pub/sub & `RedisManager.checkHealth()`; added `redis-adapter.integration.test.ts`, `scripts/with-local-stack.sh`, and [docs/verification/env-proof.md](docs/verification/env-proof.md).
- `2026-11-29`: Step 2 (`f601ef3`) completed adversarial audit in [docs/verification/gap-report.md](docs/verification/gap-report.md) and reopened P0–P11.
- `2026-11-29`: Step 3 (`a1a9f36`, `4ead51d`, `3d83c87`) enforced strict §1.5 Vitest thresholds, closed `money.ts`/`bill.ts` to `100%` and `api` to `85.51%` branches, verified dynamic RLS across `>=40` tables + all 3 append-only triggers, and added Redis-down, DB-pause, price-tamper & 60s KDS WS recovery drills.
- `2026-11-29`: Step 4 (`e85ca77`–`2afe537`) wired live Console REST/Socket.IO handlers (`apps/console`), built 4-context Playwright suite (`apps/e2e`), fixed 6 live E2E bugs, tracked `.env.production.example`, added CI `e2e` + `test:coverage` gates, and added brand logo + open-source README/contributing guide (`55f5e0b`).
- `2026-11-29`: Step 5 added Redis read-through public catalog caching (`public-cache.ts`, `600 VU` `p95` `647.96ms -> 15.1ms`), live `86` `no-store` bypass, `GuestDiningApp` `game:*` WebSocket sync, `KdsBoard` fake-timer UI test, `ui-flows.spec.ts` (P1/P2/P9 E2E), Chromium `lcpMs=232` probe, `@tableflow/db` unit config cleanup, and [docs/verification/step5-perf-and-ui-proof.md](docs/verification/step5-perf-and-ui-proof.md).
- `2026-11-29`: Adversarial re-verification session replaced inherited completion claims with a fresh ledger in [docs/verification/gap-report.md](docs/verification/gap-report.md), appended current environment evidence to [env-proof.md](docs/verification/env-proof.md), and reopened P0–P11.

---

## 11. TEST & PERF EVIDENCE
- **Clean Post-Edit Run (`task-3850`, exit `0`)**:
  - `pnpm build`: `10/10`; `pnpm typecheck`: `17/17`; `pnpm lint`: `17/17`.
  - `@tableflow/shared`: `12` files, `45` tests — `99.8%` lines / `97.35%` branches / `100%` funcs (`money.ts`, `bill.ts`, `state-machines/**` `100%`).
  - `@tableflow/api`: `18` files, `49` tests (`unit` + PG `17.12` + Redis `7.4.2`, `ALLOW_DEGRADED_REDIS=false`) — `95.56%` lines / `85.88%` branches / `99.22%` funcs (`public-cache.ts` `100%`).
  - `@tableflow/db`: `1` unit file (`5` tests, `98.93%` L / `84.21%` B / `85.71%` F) + `rls.integration.test.ts` (`4/4` on PG `17.12`).
  - **Console / Guest / Satellite packages**: `@tableflow/worker` (`5` tests, `88.49%` L / `87.71%` B), `@tableflow/console` (`12` tests, `88.1%` L / `72.21%` B), `@tableflow/guest` (`7` tests, `75.76%` L / `75.65%` B), `@tableflow/ui` (`3` tests, `100%`), `@tableflow/games` (`5` tests, `88.48%` L / `82.56%` B), `@tableflow/payments` (`4` tests, `99.73%` L / `78.44%` B), `@tableflow/email` (`5` tests, `91.66%` L / `72.15%` B).
  - **`@tableflow/e2e` (`pnpm test:e2e`, `6 passed` in `28.2s`)**: Scenarios `(a)`–`(f)` **`CONFIRM_TO_KDS_LATENCY_MS samples=[207,179,147,110,105] p50=147 p95=207`**, live `Admin 86` -> Guest `'Sold out'` + Floor `T12` nudge & `T18` QR rotation, 2-browser Tic-Tac-Toe sync, Chromium `axe-core` contrast (`0` violations), Arabic RTL (`?lang=ar`, `390x844`), Chromium Web Vitals (`GUEST_PERF_METRICS {"ttfbMs":9,"domContentLoadedMs":29,"fcpMs":44,"lcpMs":232,"cls":0,"jsTransferBytes":158078}`).
  - **`k6` Benchmarks**: `infra/k6/smoke.js` -> `SMOKE_EXIT=0` (`150` reqs, `0%` fail, `p95=5.61ms`); `tests/load/k6-dining-flow.js` (`300->600 VUs` reads) -> `FLOW_EXIT=0` (`208,854` reqs @ `785.33/s`, `0%` fail, **`p95=15.1ms`**).
- **Backup & Restore Drill (`scripts/backup-restore-drill.sh`)**: Verified in Step 1 (`702 ms` RTO).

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
