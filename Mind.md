# Mind.md — TableFlow live state
_Last updated: 2026-11-28T22:31:30+05:30 · Agent/session: Antigravity-01 · Commit: P7 complete (committing next)_

## 0. TL;DR (3 lines max)
**Phases P0–P7 (Foundation, Catalog/Seed §21, Floor/QR/Sessions, Guest Ordering/PWA, Staff Orders/Table Ops, KDS/Expo/Reconnect, Call Waiter/Live Floor Map, and Billing/Split/Tip/Payments)** are complete and green (`pnpm build`, `typecheck`, `lint`, `91.34%` API cov, `75.19%` branches, real PG17 + Socket.IO tests).
Next up: **Phase P8 — Receipts & reviews** (`packages/email` React-Email localized EN/HI receipt template + HTML/PDF attachment, worker retry + webhook bounce tracking, `GET /v1/r/:token` public receipt & review page, `POST /v1/guest/reviews` 1–5 stars + non-gated Google link + `<= 3` star urgent manager alert, `POST /v1/guest/feedback` private feedback).
Environment note: Docker and Redis server are absent on this host; `scripts/with-local-pg.sh` runs real local PostgreSQL 17.12 and `ALLOW_DEGRADED_REDIS=true` enables Redis-degraded fallback in dev.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0: Foundation (DONE ✅)"]
    P0A["Monorepo + Configs ✅"] --> P0B["packages/shared ✅\n(Zod, Money, State Machines, RBAC)"]
    P0A --> P0C["packages/db ✅\n(Prisma Schema + RLS + Triggers)"]
    P0B --> P0D["apps/api ✅\n(Fastify, OpenAPI, Auth, Outbox, WS)"]
    P0C --> P0D
    P0D --> P0E["Scaffolds + CI + Tests ✅\n(worker, guest, console, ui, games, payments, email)"]
  end

  subgraph CoreCatalog["Phase P1-P2: Catalog & Sessions (DONE ✅)"]
    P1["P1: Catalog, Schedules,\nAdmin Menu, Demo Seed ✅"]
    P2["P2: Floors, Tables, QR Keys,\nSessions & Join Modes ✅"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → Kitchen (DONE ✅)"]
    P3["P3: Guest PWA,\nMenu, Cart, Order Submit ✅"]
    P4["P4: Staff Console,\nOrders Inbox, Routing, Table Ops ✅"]
    P5["P5: Kitchen Display (KDS),\nTimers, Bump/Recall, Expo ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: Call Waiter,\nLive SVG Floor Map, SLA ✅"]
    P7["P7: Bill Engine, Splits, Tip,\nStripe/Razorpay/Cash/Webhooks ✅"]
    P8["P8: Email Receipts (+PDF),\nReviews & Manager Alerts (NEXT ▶)"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Ship"]
    P9["P9: Wi-Fi Gate,\nLoyalty Ledger & 4 Games"]
    P10["P10: Deals Builder, Reports,\ni18n/RTL, A11y, k6, Chaos"]
    P11["P11: Prod IaC, Restore Drill,\nRunbooks & Launch Sign-Off"]
  end

  P0E --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11

  style P0A fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P0B fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P0C fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P0D fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P0E fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P1 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P2 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P3 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P4 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P5 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P6 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P7 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P8 fill:#f59e0b,color:#111,stroke:#b45309,stroke-width:2px
  style P9 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P10 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P11 fill:#e5e7eb,color:#374151,stroke:#9ca3af
```

### Overall Progress Snapshot
```text
Overall Completion: [█████████████░░░░░░░]  67% (P0–P7 DONE · Starting P8)

Phases:
  [✓] P0  Foundation (Monorepo, Config, Shared, DB+RLS, API+Auth+WS+Outbox, CI)
  [✓] P1  Catalog & Admin basics + Demo seed (§21)
  [✓] P2  Floor, Tables, QR, Sessions
  [✓] P3  Guest menu, cart, ordering
  [✓] P4  Staff orders & table ops
  [✓] P5  Kitchen Display System (KDS)
  [✓] P6  Call waiter & live floor map
  [✓] P7  Billing, split, tip, payments
  [▶] P8  Receipts & reviews
  [ ] P9  Wi-Fi, Rewards, Games
  [ ] P10 Admin completeness, reports, hardening
  [ ] P11 Launch readiness

Modules & Apps Status:
  [✓] packages/config     [✓] packages/shared (bill+routing+kds) [✓] packages/db (RLS + 0002 migr + §21 seed)
  [✓] apps/api (91.34%)   [✓] apps/worker (scaffold)             [✓] apps/guest (Next 15 PWA `/t/[tableCode]`)
  [✓] apps/console (Cashier+KDS+Orders+LiveFloor+Admin) [✓] packages/ui [✓] packages/payments (Stripe+Razorpay+Mock+Manual)
  [✓] packages/email      [✓] packages/games

Features (F1–F12):
  F1 QR/Sessions [█]  F2 Menu [█]      F3 Cart/Order [█]  F4 Staff Ops [█]
  F5 KDS [█]          F6 Engage [░]    F7 Floor/Help [█]  F8 Billing/Pay [█]
  F9 Receipts/Rev [░] F10 Console [█]  F11 Admin [▓]      F12 Notify [░]
```

---

## 1. CURRENT STATE
- Current phase: `P7 — Billing, split, tip, payments` · Status: `done` (Transitioning to `P8 — Receipts & reviews`)
- Last green build: local working tree (committing P7 next) · Test counts: API `27` tests (`9` files, `91.34%` lines/stmts, `75.19%` branches, `97.91%` funcs) + Console `8` tests + Guest `3` tests + Shared `40` tests (10k `fast-check`) + DB `5` tests + Payments `3` tests + UI/Email/Games/Worker all green
- Running locally with: `./scripts/with-local-pg.sh ./node_modules/.bin/pnpm dev` (ports: guest `3000`, console `5173`, api `4000`)

---

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Evidence (test/report path) |
|---|---|---|---|
| P0 — Foundation | done | yes | Commit `919f32c`: build/typecheck/lint/tests green, PG17 RLS across 45+ tables, Auth/RBAC/Outbox/WS integration green, `/readyz` verified |
| P1 — Catalog & Admin basics | done | yes | Commit `f2df027`: `packages/shared/src/__tests__/catalog.test.ts` (DST/overnight schedules, allergen matrix, i18n fallback; 99.73% cov), `packages/db/src/seed.ts` (45 dishes, 18 tables, 6 stations, 2 deals), `apps/api/src/__tests__/catalog.integration.test.ts` (< 120 KB gz, ETag 304, 86 outbox->WS), `apps/console/src/App.test.tsx` (Admin Menu Manager + axe) |
| P2 — Floor, Tables, QR, Sessions | done | yes | Commit `f29dd8d`: Migration `0002_p2_join_requests` (`session_join_requests` w/ RLS), `apps/api/src/lib/qr.ts` (HMAC-SHA256 truncated-16B, 100% cov), `apps/api/src/__tests__/qr-sessions.integration.test.ts` (20-parallel QR scan concurrency -> 1 active session, tamper audit + 403, rotation invalidating old QR, `staff_code`/`host_approval` flows, geofence soft warning, dirty/blocked 409, printable A4 SVG QR sheet, idle expiry), `apps/console/src/components/FloorEditor.tsx` (+ axe) |
| P3 — Guest menu, cart, ordering | done | yes | Commit `da386bc`: `packages/shared/src/ordering.ts` + `ordering.test.ts` (99.78% shared cov), `apps/api/src/routes/guest-ordering.ts` + `guest-ordering.integration.test.ts` (concurrent 2-phone cart edits w/ Socket.IO sync, `/v1/sync` guest authZ, modifier/variant/21+ enforcement, `Idempotency-Key` replay, finite stock partial-accept + decrement, cooldown 429, cancel-before-confirm), `apps/guest` Next 15 PWA `/t/[tableCode]` (theming, search/dietary/allergen exclusion, EN/HI, `ItemDetailSheet`, `CartAndOrdersDrawer`, IndexedDB offline queue + `axe-core` clean) |
| P4 — Staff orders & table ops | done | yes | Commit `21f7b38`: `packages/shared/src/routing.ts` + `routing.test.ts`, `apps/api/src/routes/staff-orders.ts` + `staff-orders.integration.test.ts` (double-confirm lock `< 500ms`, `kds.ticket.created` Expo/station outbox->WS, reject + finite stock restore, staff-assisted orders, void/comp w/ `ITEM_VOID_SERVED` RBAC & `audit_logs`, session transfer/merge/status), `apps/console/src/components/StaffOrdersInbox.tsx` (+ axe) |
| P5 — Kitchen Display System | done | yes | Commit `15a6b0b`: `packages/shared/src/kds.ts` + `kds.test.ts` (SLA color timers/thresholds), `apps/api/src/routes/kds.ts` + `devices.ts` (`/v1/devices`, `/v1/admin/stations`, `/v1/admin/routing-rules`, `/v1/kds/tickets`, `start-preparing`/`bump`/`recall`/`serve` w/ station isolation), `apps/api/src/__tests__/kds.integration.test.ts` (E2E Guest->Confirm->KDS->Ready->Recall->Serve + disconnect `/v1/sync` reconnect chaos test), `apps/console/src/components/KdsBoard.tsx` (+ axe) |
| P6 — Call waiter & live floor map | done | yes | Commit `cc8bf06`: `packages/shared/src/schemas/service-request.ts`, `apps/api/src/routes/service-requests.ts` (`POST /v1/guest/service-requests` w/ coalescing + 30s cooldown, `GET /v1/service-requests`, `ack`, `resolve`, `GET /v1/floor/live`, `escalateOverdueServiceRequests` SLA escalator), `apps/api/src/__tests__/service-requests.integration.test.ts`, Guest `CallWaiterSheet` + Console live `FloorEditor` (+ axe) |
| P7 — Billing, split, tip, payments | done | yes | `packages/shared/src/bill.ts` (99.32% cov, 10k `fast-check`), `packages/payments` (Mock/Manual/Stripe/Razorpay HMAC webhooks), `apps/api/src/routes/billing.ts` + `billing-sync.ts` + `billing.integration.test.ts` (92.44% cov, claim locks, 409 version mismatch, Idempotency-Key, 5 split modes, webhooks + out-of-order + dedupe, session close -> `closed`/`dirty`, Cashier capture/adjust/void/refund/reconcile, stale job), Guest `BillAndPaySheet` + Console `CashierView` (+ axe) |
| P8 — Receipts & reviews | not-started | no | — |
| P9 — Wi-Fi, Rewards, Games | not-started | no | — |
| P10 — Admin completeness, reports, hardening | not-started | no | — |
| P11 — Launch readiness | not-started | no | — |

---

## 3. NEXT ACTION
Implement Phase P8 — Receipts & reviews:
1. Build HTML/text/PDF receipt generator (`packages/email/src/receipt.ts`) supporting `en`/`hi` localization, venue GSTIN/tax breakdown, line items, payments, and signed shareable token.
2. Add worker receipt dispatcher + bounce tracking & retry (`apps/worker/src/receipts.ts`) plus API routes `POST /v1/guest/receipt-email`, `GET /v1/r/:token`, `POST /v1/cashier/receipts/:id/resend`, `POST /v1/webhooks/email`, `POST /v1/guest/reviews` (1–5 stars, non-gated Google link, `<= 3` star urgent manager alert), and `POST /v1/guest/feedback`.
3. Add post-pay Receipt/Email/Star Rating UI (`ReceiptAndReviewSheet.tsx`) in `apps/guest` and low-rating Review Alert panel in `apps/console`.

---

## 4. IN-FLIGHT / UNCOMMITTED
- None (Phase P7 verified cleanly and committing on `main`).

---

## 5. DECISIONS (ADR-lite)
| ID | Date | Decision | Why | Alternatives rejected |
|---|---|---|---|---|
| D1 | 2026-11-28 | Enforce PostgreSQL RLS with `FORCE ROW LEVEL SECURITY` + non-superuser `tableflow_app` role and `set_config('app.tenant_id', ..., true)` inside transactions | Superusers and table owners bypass normal RLS; `set_config(..., is_local=true)` prevents pooled connection leakage | App-only `WHERE tenant_id = ?` filters; global `SET` |
| D2 | 2026-11-28 | Symlink `mind.md -> Mind.md` at repo root | `implementation.md` specifies `Mind.md` while user requested `mind.md`; symlink keeps a single authoritative file | Duplicate files (guaranteed drift) |
| D3 | 2026-11-28 | Use `jose` (HS256) + `@node-rs/argon2` (`m=65536, t=3, p=1`) + Node `crypto` AES-256-GCM/HMAC + RFC-6238 TOTP | Meets ASVS L2 & §12.2 parameters with zero custom crypto primitives | `bcrypt`/`scrypt` |
| D4 | 2026-11-28 | Support graceful Redis fallback (`ALLOW_DEGRADED_REDIS`) in `apps/api` and `apps/worker` | §14 requires REST to keep working if Redis is down, and this host lacks `redis-server`/Docker | Crashing boot when Redis is absent |
| D5 | 2026-11-28 | Commit refresh-token reuse family revocation before throwing `AppError` outside `withSystemDb` | Throwing inside `withSystemDb` triggers `ROLLBACK`, which would undo family revocation on reuse detection | Throwing inside transaction callback |
| D6 | 2026-11-28 | Add `scripts/with-local-pg.sh` helper using PostgreSQL 17.12 binaries in `.pgdata` (port 55432) | Host sandbox isolates loopback per command and lacks Docker; wrapper enables real PG17 integration testing inside sandbox | Mocking Postgres (forbidden by §1.7) |
| D7 | 2026-11-28 | Implement schedule window evaluation with `Intl.DateTimeFormat` (`formatToParts`) in `packages/shared/src/catalog.ts` | Zero extra dependencies, handles arbitrary IANA timezones, midnight-spanning windows, and DST transitions accurately | Moment/Luxon bundle bloat |

---

## 6. ASSUMPTIONS (made because the spec was silent)
- A1: Local host runs Node `v20.20.2` and PostgreSQL `17.12` (no Docker/Redis daemon installed). Package `engines` supports `>=20.20.0` while CI/Dockerfiles target Node 22 LTS and Postgres 16 + Redis 7.
- A2: `tableflow_app` runtime DB role (`NOSUPERUSER NOBYPASSRLS`) is created during DB migration when privileged; tests use `DIRECT_DATABASE_URL` for setup/migrations and `DATABASE_URL` (`tableflow_app`) for runtime queries.
- A3: Integration tests archiving test tenants update `tenants.status = 'archived'` instead of hard-deleting `tenants`, preserving append-only `audit_logs` immutability triggers.

---

## 7. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | Medium | Docker and `redis-server` are absent on this host | Run `docker --version` / `redis-cli` | Run CI workflow (`services: postgres, redis`) or install Docker/Redis locally |

---

## 8. BACKLOG (deferred work, each guarded by a feature flag)
- B1: `PrinterAdapter` hardware ESC/POS network socket implementation beyond interface (tracked for P4).
- B2: Live Stripe/Razorpay API calls when keys are absent (guarded behind `PAYMENT_PROVIDER_DEFAULT=mock`, implemented in P7).

---

## 9. HUMAN ACTIONS NEEDED
- [ ] Install Docker / Redis on local machine if running full `infra/docker-compose.yml` stack locally (otherwise `scripts/with-local-pg.sh` runs real PG17 + degraded Redis mode).
- [ ] Provide Stripe / Razorpay test keys and Resend API key in `.env` when testing real external sandboxes (P7/P8).

---

## 10. API / EVENT / SCHEMA CHANGELOG
- `2026-11-28`: P0 baseline schema (`0001_init`), RLS across all 45+ `tenant_id` tables, append-only triggers on `order_events`/`loyalty_ledger`/`audit_logs`, Auth/PIN/TOTP/Devices/Audit/Sync/Ops REST API (`docs/api/openapi.json`), Socket.IO gateway + outbox publisher.
- `2026-11-28`: P1 added `GET /v1/public/venues/:slug`, `GET /v1/public/venues/:slug/menu` (ETag/304, schedule eval, i18n fallback, filters), `/v1/admin/menus|categories|items|allergens|media|catalog/export`, `PATCH /v1/admin/items/:id/availability` (86 outbox event), Admin Menu Manager UI, and full 45-item §21 Spice & Co. seed.
- `2026-11-28`: P2 added `0002_p2_join_requests` (`session_join_requests`), HMAC-SHA256 QR signing & rotation (`POST /v1/admin/tables/:id/qr/rotate`, `GET /v1/admin/qr/sheet`), `/v1/admin/floors|sections|tables`, `/v1/guest/sessions/resolve|code|join-requests|approve`, `GET /v1/guest/session`, `PATCH /v1/guest/participant`, guest JWT + cookie auth & WS room bounds, and Console SVG `FloorEditor`.
- `2026-11-28`: P3 added shared ordering math/schemas (`packages/shared/src/ordering.ts`), guest `Idempotency-Key` & `/v1/sync` support, `GET/PUT/DELETE /v1/guest/cart*`, `POST /v1/guest/orders` (server pricing, atomic stock decrement, cooldown, `order.submitted` outbox), `POST /v1/guest/orders/:id/cancel`, and Next.js 15 mobile-first Guest PWA (`/t/[tableCode]`, filters/allergens/EN-HI, `ItemDetailSheet`, `CartAndOrdersDrawer`, IndexedDB offline queue).
- `2026-11-28`: P4 added pure `evaluateStationRouting` (`packages/shared/src/routing.ts`), `GET /v1/orders`, `POST /v1/orders` (staff-assisted), `POST /v1/orders/:id/confirm` (double-confirm `FOR UPDATE` + station routing + KDS ticket outbox), `POST /v1/orders/:id/reject`, `POST /v1/order-items/:id/void` (`ITEM_VOID_SERVED` RBAC + subtotal/order status derivation), `/v1/sessions/:id/transfer|merge`, `PATCH /v1/tables/:id/status`, and Console `StaffOrdersInbox`.
- `2026-11-28`: P5 added `computeKdsTimerState` (`packages/shared/src/kds.ts`), `GET /v1/devices`, `/v1/admin/stations`, `/v1/admin/routing-rules`, `GET /v1/kds/tickets`, `POST /v1/kds/items/:id/{start-preparing,bump,recall,serve}`, and Console dark-mode `KdsBoard` (`/kds` view w/ allergy alert, timers, Expo, wake lock).
- `2026-11-28`: P6 added `POST /v1/guest/service-requests` (coalescing + 30s cooldown), `GET /v1/service-requests`, `/ack`, `/resolve`, `GET /v1/floor/live`, `escalateOverdueServiceRequests` SLA escalator, Guest `CallWaiterSheet`, and Console live SVG `FloorEditor` call badges & queue.
- `2026-11-28`: P7 added pure `calculateBill` & `calculateBillSplitAmount` (`packages/shared/src/bill.ts`), `StripePaymentProvider`/`RazorpayPaymentProvider`/`MockPaymentProvider`/`ManualPaymentProvider` (`packages/payments`), `/v1/guest/bill*`, `POST /v1/guest/bill/payments/intent` (`Idempotency-Key` + 409 version guard + 120s claim locks), encapsulated raw-body `POST /v1/webhooks/:provider`, `/v1/bills*`, `/v1/cashier/*` (cash capture, adjust, void, refund, EOD reconciliation), `reconcileStalePendingPayments`, Guest `BillAndPaySheet`, and Console `CashierView`.

---

## 11. TEST & PERF EVIDENCE
- **@tableflow/shared**: 11 test files, 40 unit + property tests (`bill` 99.32% w/ 10k `fast-check` runs, `catalog`, `ordering`, `routing`, `kds`, `state-machines`, `money`, `rbac`, `i18n`, `events`, `id`; **99.62%** total lines).
- **@tableflow/payments**: 1 test file, 3 tests (Mock, Manual, Stripe `t=...,v1=`, Razorpay `X-Razorpay-Signature` HMAC).
- **@tableflow/db**: 2 test files, 5 tests (1 unit + 4 real PG17 RLS/trigger/index integration tests).
- **@tableflow/api**: 9 test files, 27 tests (6 unit + 21 real PG17 integration tests) — **91.34%** lines/stmts, **75.19%** branches, **97.91%** functions (`billing.ts`: **92.44%** lines, `billing-sync.ts`: **92.74%** lines). Split claims, idempotent intents, signed webhooks, out-of-order guard, cash capture, refunds, and session close verified.
- **@tableflow/guest**: 2 test files, 3 tests (`GuestLandingView` + `GuestDiningApp` catalog/cart/order/call-waiter + split-bill/claim/409 recovery/mock pay w/ `axe-core` clean).
- **@tableflow/console**: 1 test file, 8 tests (RBAC nav + Admin Menu + Live SVG `FloorEditor` + `StaffOrdersInbox` + `KdsBoard` + `CashierView` w/ `axe-core` clean).
- **@tableflow/ui**, **@tableflow/email**, **@tableflow/games**, **@tableflow/worker**: all passing.

---

## 12. COMMANDS CHEATSHEET
```bash
./node_modules/.bin/pnpm build
./node_modules/.bin/pnpm typecheck
./node_modules/.bin/pnpm lint
./node_modules/.bin/pnpm test:unit
./scripts/with-local-pg.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && ./node_modules/.bin/pnpm seed && ./node_modules/.bin/pnpm test'
./scripts/with-local-pg.sh ./node_modules/.bin/pnpm --filter @tableflow/api openapi:export
```
