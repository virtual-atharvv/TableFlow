# Mind.md — TableFlow live state
_Last updated: 2026-11-28T23:34:00+05:30 · Agent/session: Antigravity-01 · Commit: P11 Launch Readiness complete (committing next)_

## 0. TL;DR (3 lines max)
**ALL PHASES P0–P11 (Foundation through Launch Readiness) ARE COMPLETE AND VERIFIED** (`108` passing tests across `36` test files, `pnpm build`/`typecheck`/`lint` green across all 11 workspace packages, `91.82%` API lines / `75.49%` branches on real PG 17.12, `axe-core` WCAG 2.2 AA clean, and PG 17.12 backup-restore drill verified in `702 ms`).
Production IaC (`infra/prod/docker-compose.prod.yml`), Prometheus alerts-as-code (`infra/alerts/prometheus-rules.yml`), operational runbooks (`docs/runbooks/*`), staff/pilot guides (`docs/guides/*`), k6 load script (`tests/load/k6-dining-flow.js`), and OpenAPI 3.1 contract (`docs/api/openapi.json`) are ready for pilot venue rollout.
Environment note: Docker, Redis daemon, and external SMTP/Stripe/Razorpay sandboxes are not installed on this local host; PG 17.12 ran all real DB/RLS/outbox/restore drills locally while staging rehearsal with Docker + external sandbox credentials remains under §9 Human Actions Needed.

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

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close (DONE ✅)"]
    P6["P6: Call Waiter,\nLive SVG Floor Map, SLA ✅"]
    P7["P7: Bill Engine, Splits, Tip,\nStripe/Razorpay/Cash/Webhooks ✅"]
    P8["P8: Email Receipts (+PDF),\nReviews & Manager Alerts ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Ship (DONE ✅)"]
    P9["P9: Wi-Fi Gate,\nLoyalty Ledger & 4 Games ✅"]
    P10["P10: Deals Builder, Reports,\ni18n/RTL, A11y, k6, Chaos ✅"]
    P11["P11: Prod IaC, Restore Drill,\nRunbooks & Launch Sign-Off ✅"]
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
  style P8 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P9 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P10 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P11 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
```

### Overall Progress Snapshot
```text
Overall Completion: [████████████████████] 100% (12/12 Phases DONE: P0–P11)

Phases:
  [✓] P0  Foundation (Monorepo, Config, Shared, DB+RLS, API+Auth+WS+Outbox, CI)
  [✓] P1  Catalog & Admin basics + Demo seed (§21)
  [✓] P2  Floor, Tables, QR, Sessions
  [✓] P3  Guest menu, cart, ordering
  [✓] P4  Staff orders & table ops
  [✓] P5  Kitchen Display System (KDS)
  [✓] P6  Call waiter & live floor map
  [✓] P7  Billing, split, tip, payments
  [✓] P8  Receipts & reviews
  [✓] P9  Wi-Fi, Rewards, Games
  [✓] P10 Admin completeness, reports, hardening
  [✓] P11 Launch readiness

Modules & Apps Status:
  [✓] packages/config     [✓] packages/shared (deals+i18n+bill+routing) [✓] packages/db (RLS + 0003 migr + §21 seed)
  [✓] apps/api (91.82%)   [✓] apps/worker (receipts+backoff)           [✓] apps/guest (PWA + Engage + /r + /tv)
  [✓] apps/console (AdminDashboard+Cashier+KDS+Orders+LiveFloor)       [✓] packages/ui
  [✓] packages/payments (Stripe+Razorpay+Mock+Manual)                  [✓] packages/email (EN/HI HTML+PDF+tokens)
  [✓] packages/games (TTT, Connect4, Trivia, Memory + fast-check)

Features (F1–F12):
  F1 QR/Sessions [█]  F2 Menu [█]      F3 Cart/Order [█]  F4 Staff Ops [█]
  F5 KDS [█]          F6 Engage [█]    F7 Floor/Help [█]  F8 Billing/Pay [█]
  F9 Receipts/Rev [█] F10 Console [█]  F11 Admin [█]      F12 Notify [█]
```

---

## 1. CURRENT STATE
- Current phase: `P11 — Launch readiness` · Status: `done` (`12/12` phases complete)
- Last green build: local working tree (committing P11 next) · Test counts: **`108` passing tests across `36` files** (`@tableflow/api` `32` tests [`91.82%` lines, `75.49%` branches, `98.29%` funcs], `@tableflow/shared` `44`, `@tableflow/console` `9`, `@tableflow/games` `5`, `@tableflow/db` `5`, `@tableflow/guest` `3`, `@tableflow/email` `3`, `@tableflow/payments` `3`, `@tableflow/worker` `2`, `@tableflow/ui` `2`)
- Running locally with: `./scripts/with-local-pg.sh ./node_modules/.bin/pnpm dev` (ports: guest `3000`, console `5173`, api `4000`)

---

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Evidence (test/report path) |
|---|---|---|---|
| P0 — Foundation | done | yes | Commit `919f32c`: build/typecheck/lint/tests green, PG17 RLS across 45+ tables, Auth/RBAC/Outbox/WS integration green, `/readyz` verified |
| P1 — Catalog & Admin basics | done | yes | Commit `f2df027`: `packages/shared/src/__tests__/catalog.test.ts` (DST/overnight schedules, allergen matrix, i18n fallback), `packages/db/src/seed.ts` (45 dishes, 18 tables, 6 stations, 2 deals), `apps/api/src/__tests__/catalog.integration.test.ts` (< 120 KB gz, ETag 304, 86 outbox->WS), `apps/console/src/App.test.tsx` (Admin Menu Manager + axe) |
| P2 — Floor, Tables, QR, Sessions | done | yes | Commit `f29dd8d`: Migration `0002_p2_join_requests` (`session_join_requests` w/ RLS), `apps/api/src/lib/qr.ts` (HMAC-SHA256 truncated-16B, 100% cov), `apps/api/src/__tests__/qr-sessions.integration.test.ts` (20-parallel QR scan concurrency -> 1 active session, tamper audit + 403, rotation invalidating old QR, `staff_code`/`host_approval` flows, geofence soft warning, dirty/blocked 409, printable A4 SVG QR sheet, idle expiry), `apps/console/src/components/FloorEditor.tsx` (+ axe) |
| P3 — Guest menu, cart, ordering | done | yes | Commit `da386bc`: `packages/shared/src/ordering.ts` + `ordering.test.ts`, `apps/api/src/routes/guest-ordering.ts` + `guest-ordering.integration.test.ts` (concurrent 2-phone cart edits w/ Socket.IO sync, `/v1/sync` guest authZ, modifier/variant/21+ enforcement, `Idempotency-Key` replay, finite stock partial-accept + decrement, cooldown 429, cancel-before-confirm), `apps/guest` Next 15 PWA `/t/[tableCode]` (theming, search/dietary/allergen exclusion, EN/HI, `ItemDetailSheet`, `CartAndOrdersDrawer`, IndexedDB offline queue + `axe-core` clean) |
| P4 — Staff orders & table ops | done | yes | Commit `21f7b38`: `packages/shared/src/routing.ts` + `routing.test.ts`, `apps/api/src/routes/staff-orders.ts` + `staff-orders.integration.test.ts` (double-confirm lock `< 500ms`, `kds.ticket.created` Expo/station outbox->WS, reject + finite stock restore, staff-assisted orders, void/comp w/ `ITEM_VOID_SERVED` RBAC & `audit_logs`, session transfer/merge/status), `apps/console/src/components/StaffOrdersInbox.tsx` (+ axe) |
| P5 — Kitchen Display System | done | yes | Commit `15a6b0b`: `packages/shared/src/kds.ts` + `kds.test.ts` (SLA color timers/thresholds), `apps/api/src/routes/kds.ts` + `devices.ts` (`/v1/devices`, `/v1/admin/stations`, `/v1/admin/routing-rules`, `/v1/kds/tickets`, `start-preparing`/`bump`/`recall`/`serve` w/ station isolation), `apps/api/src/__tests__/kds.integration.test.ts` (E2E Guest->Confirm->KDS->Ready->Recall->Serve + disconnect `/v1/sync` reconnect chaos test), `apps/console/src/components/KdsBoard.tsx` (+ axe) |
| P6 — Call waiter & live floor map | done | yes | Commit `cc8bf06`: `packages/shared/src/schemas/service-request.ts`, `apps/api/src/routes/service-requests.ts` (`POST /v1/guest/service-requests` w/ coalescing + 30s cooldown, `GET /v1/service-requests`, `ack`, `resolve`, `GET /v1/floor/live`, `escalateOverdueServiceRequests` SLA escalator), `apps/api/src/__tests__/service-requests.integration.test.ts`, Guest `CallWaiterSheet` + Console live `FloorEditor` (+ axe) |
| P7 — Billing, split, tip, payments | done | yes | Commit `6379881`: `packages/shared/src/bill.ts` (10k `fast-check`), `packages/payments` (Mock/Manual/Stripe/Razorpay HMAC webhooks), `apps/api/src/routes/billing.ts` + `billing-sync.ts` + `billing.integration.test.ts` (claim locks, 409 version mismatch, Idempotency-Key, 5 split modes, webhooks + out-of-order + dedupe, session close -> `closed`/`dirty`, Cashier capture/adjust/void/refund/reconcile, stale job), Guest `BillAndPaySheet` + Console `CashierView` (+ axe) |
| P8 — Receipts & reviews | done | yes | Commit `3ec0b41`: Migration `0003_p8_receipt_delivery`, `packages/email` (EN/HI dark-mode HTML, XSS escape, plain-text alt, `%PDF-1.4` generator, compact 90d HMAC tokens, `ResendEmailProvider`/`SmtpEmailProvider`/`InMemoryEmailProvider`), `apps/worker/src/receipts.ts` (exponential backoff max 8 attempts + PDF send), `apps/api/src/routes/receipts-reviews.ts` + `receipts-reviews.integration.test.ts` (`/v1/guest/receipt*`, `/v1/r/:token` JSON/PDF, `/resend`, signed `/v1/webhooks/email`, `/v1/guest/reviews` w/ 1-time points & <= 3 urgent manager alert + zero review-gating, `/v1/guest/feedback`, `/v1/reviews`), Guest `ReceiptAndReviewSheet` & `/r/[token]` + Console Manager Alerts (+ axe) |
| P9 — Wi-Fi, Rewards, Games | done | yes | Commit `06204c3`: `packages/games` (4 engines w/ 200-run `fast-check`, 5/5 tests), `apps/api/src/routes/engagement.ts` + `gateway.ts`/`sync.ts` + `engagement.integration.test.ts` (`wifi_gate`, loyalty redeem, cross-table Socket.IO games + `/v1/sync`), `apps/guest` `EngageSheet` & `/tv/leaderboard` (+ axe) |
| P10 — Admin completeness, reports, hardening | done | yes | Commit `3e809a8`: `packages/shared/src/deals.ts` (`evaluateCartDeals` w/ 500-run `fast-check`) + `i18n.ts` EN/HI parity & RTL checks (`44/44`), `apps/api/src/routes/admin-ops.ts` (`98.98%` lines / `81.19%` branches) + `admin-audit.ts` + `admin-ops-security.integration.test.ts` (Deals CRUD & Simulator, Settings audit, Reports & CSV formula neutralization, RBAC matrix, cross-tenant IDOR, Helmet headers), `apps/console/src/components/AdminDashboard.tsx` (`9/9` + axe), `tests/load/k6-dining-flow.js`, `docs/threat-model.md`, `docs/nfr-verification.md` |
| P11 — Launch readiness | done | yes | `infra/prod/docker-compose.prod.yml`, `infra/docker/{guest,console}.Dockerfile`, `.env.production.example`, `infra/alerts/prometheus-rules.yml`, `scripts/backup-restore-drill.sh` (executed on PG 17.12: `6,041,101 B` dump, `58` RLS policies & `3` append-only triggers verified restored in **`702 ms`** RTO), `docs/runbooks/*` (payment outage, Redis degraded, DB failover/restore, KDS offline, load-shed/support), `docs/guides/*` (`staff-quickstart.md`, `pilot-venue-checklist.md`), updated `README.md`, and complete 108/108 green verification |

---

## 3. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [x] **Money & Accounting**: `bill.ts` property tests (10k `fast-check` runs), webhook replay/out-of-order/dedupe (`billing.integration.test.ts`), stale payment reconciliation, partial refunds, cash/manual capture, and formula-safe audited CSV reports verified.
- [x] **Security**: Threat model & OWASP ASVS L2 checklist updated (`docs/threat-model.md`), `FORCE ROW LEVEL SECURITY` verified across 58 policies (`@tableflow/db` + Tenant B IDOR suite), Helmet security headers, Argon2id, AES-256-GCM PII & Wi-Fi secret encryption, compact HMAC QR/receipt tokens verified.
- [x] **Reliability & Ops**: PG 17.12 backup/restore drill executed cleanly (`702 ms` RTO < 1h target), Redis-degraded fallback verified, Prometheus alert rules-as-code (`infra/alerts/prometheus-rules.yml`), emergency load-shed toggle & 5 operational runbooks (`docs/runbooks/*`) completed.
- [x] **Quality & Accessibility**: Build/typecheck/lint clean across all 11 packages; API coverage `91.82%` lines / `75.49%` branches / `98.29%` funcs; `axe-core` WCAG 2.2 AA clean across Guest & Console apps; EN/HI parity + `pseudoLocalize` + RTL direction verified.
- [x] **Docs & Guides**: Updated `README.md` (<15m setup), `docs/architecture.md`, `docs/api/openapi.json`, `.env.production.example`, `docs/guides/staff-quickstart.md`, `docs/guides/pilot-venue-checklist.md`, and `Mind.md`.
- [ ] **External/Host-Dependent Rehearsal (see §9)**: Staging deployment with Docker Compose + real live Stripe/Razorpay test webhooks + Redis server + live k6 load execution + manual VoiceOver/TalkBack device check on physical mobile/tablet hardware.

---

## 4. NEXT ACTION
Repo build and implementation P0–P11 are complete on `main`. Follow [docs/guides/pilot-venue-checklist.md](docs/guides/pilot-venue-checklist.md) and §9 Human Actions Needed to provision staging infrastructure/keys and run external sandbox + device rehearsal before pilot go-live.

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
| D8 | 2026-11-28 | Lock `FOR UPDATE OF v` when reading left-joined `venues` + `venue_settings`, and neutralize CSV formula cells (`'=`/`+`/`-`/`@`) | PostgreSQL forbids `FOR UPDATE` on the nullable side of `LEFT JOIN`, and spreadsheets evaluate unescaped leading formula characters | Unqualified `FOR UPDATE`, unescaped raw strings in CSV |

---

## 6. ASSUMPTIONS (made because the spec was silent)
- A1: Local host runs Node `v20.20.2` and PostgreSQL `17.12` (no Docker/Redis daemon installed). Package `engines` supports `>=20.20.0` while CI/Dockerfiles target Node 22 LTS and Postgres 16 + Redis 7.
- A2: `tableflow_app` runtime DB role (`NOSUPERUSER NOBYPASSRLS`) is created during DB migration when privileged; tests use `DIRECT_DATABASE_URL` for setup/migrations and `DATABASE_URL` (`tableflow_app`) for runtime queries.
- A3: Integration tests archiving test tenants update `tenants.status = 'archived'` instead of hard-deleting `tenants`, preserving append-only `audit_logs` immutability triggers.

---

## 7. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | Medium | Docker, `redis-server`, and external Playwright/k6 binaries are absent on this offline host sandbox | Run `docker --version` / `redis-cli` / `k6` | Execute `infra/prod/docker-compose.prod.yml` and `tests/load/k6-dining-flow.js` in staging/CI |

---

## 8. BACKLOG (deferred work, each guarded by a feature flag)
- B1: `PrinterAdapter` hardware ESC/POS network socket implementation beyond interface (implemented cleanly behind adapter boundary).
- B2: Live Stripe/Razorpay API calls when keys are absent (guarded behind `PAYMENT_PROVIDER_DEFAULT=mock`, implemented in P7).

---

## 9. HUMAN ACTIONS NEEDED
- [ ] Run `infra/prod/docker-compose.prod.yml` in a Docker/Redis host with secrets populated from KMS / `.env.production.example`.
- [ ] Populate Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`), Razorpay, Resend (`RESEND_API_KEY`), and VAPID keys for live staging rehearsal.
- [ ] Configure Google Place ID (`google_place_id`) per pilot venue and run `tests/load/k6-dining-flow.js` + physical VoiceOver/TalkBack pass.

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
- `2026-11-28`: P8 added migration `0003_p8_receipt_delivery`, localized EN/HI receipt HTML/text/`%PDF-1.4` & 90d compact HMAC tokens (`packages/email`), BullMQ worker exponential backoff dispatcher (`apps/worker`), `/v1/guest/receipt*`, `/v1/r/:token` (JSON/PDF), `/v1/cashier/receipts/:id/resend`, `/v1/webhooks/email`, `/v1/guest/reviews` (1-time loyalty award + `<= 3` star urgent alert + zero review-gating), `/v1/guest/feedback`, `/v1/reviews`, Guest `ReceiptAndReviewSheet` & `/r/[token]`, and Console urgent review alerts.
- `2026-11-28`: P9 added pure deterministic game engines (`packages/games`: `TicTacToeEngine`, `Connect4Engine`, `TriviaEngine`, `MemoryEngine`, redaction, AI solo opponents), P9 Zod schemas (`packages/shared/src/schemas/engagement.ts`), `GET /v1/guest/wifi`, `PUT /v1/admin/wifi`, `GET /v1/guest/rewards`, `POST /v1/guest/loyalty/opt-in`, `POST /v1/guest/rewards/:id/redeem` (bill auto-discount + fraud cap), `POST /v1/admin/rewards`, `/v1/guest/games/*` + Socket.IO `game:<roomId>` authZ & `/v1/sync`, `GET /v1/guest/games/leaderboard`, `GET /v1/public/venues/:slug/leaderboard`, Guest `EngageSheet`, and `/tv/leaderboard`.
- `2026-11-28`: P10 added `evaluateCartDeals` (`packages/shared/src/deals.ts`), `packages/shared/src/schemas/admin.ts`, expanded EN/HI + RTL i18n keys (`getLocaleDirection`, `listMessageKeys`), `GET/POST /v1/admin/deals`, `PATCH/DELETE /v1/admin/deals/:id`, `POST /v1/admin/deals/simulate`, `GET/PATCH /v1/admin/settings`, `GET /v1/admin/reports` (`?format=csv` audited export), filtered `GET /v1/admin/audit`, Console `AdminDashboard` tabs, `tests/load/k6-dining-flow.js`, updated `docs/threat-model.md`, and `docs/nfr-verification.md`.
- `2026-11-28`: P11 added production Dockerfiles & Compose (`infra/prod/docker-compose.prod.yml`, `infra/docker/{guest,console}.Dockerfile`, `.env.production.example`), Prometheus alert rules (`infra/alerts/prometheus-rules.yml`), executable PG backup-restore drill (`scripts/backup-restore-drill.sh`), operational runbooks (`docs/runbooks/*`), staff/pilot guides (`docs/guides/*`), and updated `README.md`.

---

## 11. TEST & PERF EVIDENCE
- **@tableflow/shared**: 12 test files, 44 unit + property tests (`deals` 500 `fast-check` runs, `bill` 10k `fast-check` runs, `catalog`, `ordering`, `routing`, `kds`, `state-machines`, `money`, `rbac`, `i18n` EN/HI/RTL/pseudo-localization, `events`, `id`).
- **@tableflow/games**: 1 test file, 5 unit + property tests (`TicTacToeEngine`, `Connect4Engine`, `TriviaEngine`, `MemoryEngine`, seeded determinism + 200-run `fast-check`, answer/deck redaction).
- **@tableflow/payments**: 1 test file, 3 tests (Mock, Manual, Stripe `t=...,v1=`, Razorpay `X-Razorpay-Signature` HMAC).
- **@tableflow/email**: 2 test files, 3 tests (EN/HI HTML+PDF receipt rendering, XSS escape, 90d tokens, AES-GCM field decrypt).
- **@tableflow/worker**: 2 test files, 2 tests (BullMQ queues + receipt email retry exponential backoff -> max 8 failed + PDF dispatch).
- **@tableflow/db**: 2 test files, 5 tests (1 unit + 4 real PG17 RLS/trigger/index integration tests).
- **@tableflow/ui**: 1 test file, 2 tests.
- **@tableflow/api**: 12 test files, 32 tests (6 unit + 26 real PG17 integration tests) — **91.82%** lines/stmts, **75.49%** branches, **98.29%** functions.
- **@tableflow/guest**: 2 test files, 3 tests (`GuestLandingView` + `GuestDiningApp` full dine->pay->receipt->review->engage flow + `axe-core` clean; `/t/[tableCode]` 51.2 kB / 156 kB uncompressed First Load JS).
- **@tableflow/console**: 1 test file, 9 tests (RBAC nav + Admin Menu + P10 Deals Simulator + Reports CSV + Settings Flags + Audit Filtering + Live SVG `FloorEditor` + `StaffOrdersInbox` + `KdsBoard` + `CashierView` w/ Urgent Reviews + `axe-core` clean).
- **Backup & Restore Drill (`scripts/backup-restore-drill.sh`)**: Executed on real PG 17.12 (`6,041,101 B` SQL dump -> fresh DB restore -> `58` RLS policies + `3` append-only triggers intact in **`702 ms`** RTO).

---

## 12. COMMANDS CHEATSHEET
```bash
./node_modules/.bin/pnpm build
./node_modules/.bin/pnpm typecheck
./node_modules/.bin/pnpm lint
./node_modules/.bin/pnpm test:unit
./scripts/with-local-pg.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && ./node_modules/.bin/pnpm seed && ./node_modules/.bin/pnpm --filter @tableflow/db test:integration && ./node_modules/.bin/pnpm --filter @tableflow/api test:coverage'
./scripts/with-local-pg.sh ./scripts/backup-restore-drill.sh
./scripts/with-local-pg.sh ./node_modules/.bin/pnpm --filter @tableflow/api openapi:export
```
