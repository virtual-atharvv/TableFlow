# Mind.md — TableFlow live state
_Last updated: 2026-11-28T17:35:00+05:30 · Agent/session: Antigravity-01 · Commit: P2 complete (committing next)_

## 0. TL;DR (3 lines max)
**Phases P0 (Foundation), P1 (Catalog, Schedules, Admin Menu, Seed §21), and P2 (Floor, Tables, QR HMAC/Rotation, Sessions & Join Modes)** are complete and green (`pnpm build`, `typecheck`, `lint`, `91.76%` API cov, real PG17 tests).
Next up: **Phase P3 — Guest menu, cart, ordering** (`PUT/DELETE/POST /v1/guest/cart*`, `POST /v1/guest/orders` server pricing & atomic stock decrement, cancel-before-confirm, idempotency for guests, and mobile-first Next.js Guest PWA `/t/[tableCode]`).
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

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → Kitchen"]
    P3["P3: Guest PWA,\nMenu, Cart, Order Submit (NEXT ▶)"]
    P4["P4: Staff Console,\nOrders Inbox, Routing, Table Ops"]
    P5["P5: Kitchen Display (KDS),\nTimers, Bump/Recall, Expo"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: Call Waiter,\nLive SVG Floor Map, SLA"]
    P7["P7: Bill Engine, Splits, Tip,\nStripe/Razorpay/Cash/Webhooks"]
    P8["P8: Email Receipts (+PDF),\nReviews & Manager Alerts"]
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
  style P0E fill:#16a34a,color:#fff,stroke:#145309,stroke-width:2px
  style P1 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P2 fill:#16a34a,color:#fff,stroke:#14532d,stroke-width:2px
  style P3 fill:#f59e0b,color:#111,stroke:#b45309,stroke-width:2px
  style P4 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P5 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P6 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P7 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P8 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P9 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P10 fill:#e5e7eb,color:#374151,stroke:#9ca3af
  style P11 fill:#e5e7eb,color:#374151,stroke:#9ca3af
```

### Overall Progress Snapshot
```text
Overall Completion: [█████░░░░░░░░░░░░░░░]  25% (P0, P1 & P2 DONE · Starting P3)

Phases:
  [✓] P0  Foundation (Monorepo, Config, Shared, DB+RLS, API+Auth+WS+Outbox, CI)
  [✓] P1  Catalog & Admin basics + Demo seed (§21)
  [✓] P2  Floor, Tables, QR, Sessions
  [▶] P3  Guest menu, cart, ordering
  [ ] P4  Staff orders & table ops
  [ ] P5  Kitchen Display System (KDS)
  [ ] P6  Call waiter & live floor map
  [ ] P7  Billing, split, tip, payments
  [ ] P8  Receipts & reviews
  [ ] P9  Wi-Fi, Rewards, Games
  [ ] P10 Admin completeness, reports, hardening
  [ ] P11 Launch readiness

Modules & Apps Status:
  [✓] packages/config     [✓] packages/shared (99.7% cov) [✓] packages/db (RLS + 0002 migr + §21 seed)
  [✓] apps/api (91.76%)   [✓] apps/worker (scaffold)      [✓] apps/guest (PWA shell)
  [▓] apps/console (Floor+Admin) [✓] packages/ui (tokens+axe) [✓] packages/payments (iface+mock)
  [✓] packages/email      [✓] packages/games

Features (F1–F12):
  F1 QR/Sessions [█]  F2 Menu [▓]      F3 Cart/Order [░]  F4 Staff Ops [░]
  F5 KDS [░]          F6 Engage [░]    F7 Floor/Help [░]  F8 Billing/Pay [░]
  F9 Receipts/Rev [░] F10 Console [▓]  F11 Admin [▓]      F12 Notify [░]
```

---

## 1. CURRENT STATE
- Current phase: `P2 — Floor, Tables, QR, Sessions` · Status: `done` (Transitioning to `P3 — Guest menu, cart, ordering`)
- Last green build: local working tree (committing P2 next) · Test counts: API `17` tests (`4` files, `91.76%` lines/stmts, `76.11%` branches, `97.29%` funcs) + Console `4` tests + Shared `30` tests + DB `5` tests + UI/Guest/Payments/Email/Games/Worker all green
- Running locally with: `./scripts/with-local-pg.sh ./node_modules/.bin/pnpm dev` (ports: guest `3000`, console `5173`, api `4000`)

---

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Evidence (test/report path) |
|---|---|---|---|
| P0 — Foundation | done | yes | Commit `919f32c`: build/typecheck/lint/tests green, PG17 RLS across 45+ tables, Auth/RBAC/Outbox/WS integration green, `/readyz` verified |
| P1 — Catalog & Admin basics | done | yes | Commit `f2df027`: `packages/shared/src/__tests__/catalog.test.ts` (DST/overnight schedules, allergen matrix, i18n fallback; 99.73% cov), `packages/db/src/seed.ts` (45 dishes, 18 tables, 6 stations, 2 deals), `apps/api/src/__tests__/catalog.integration.test.ts` (< 120 KB gz, ETag 304, 86 outbox->WS), `apps/console/src/App.test.tsx` (Admin Menu Manager + axe) |
| P2 — Floor, Tables, QR, Sessions | done | yes | Migration `0002_p2_join_requests` (`session_join_requests` w/ RLS), `apps/api/src/lib/qr.ts` (HMAC-SHA256 truncated-16B, 100% cov), `apps/api/src/__tests__/qr-sessions.integration.test.ts` (20-parallel QR scan concurrency -> 1 active session, tamper audit + 403, rotation invalidating old QR, `staff_code`/`host_approval` flows, geofence soft warning, dirty/blocked 409, printable A4 SVG QR sheet, idle expiry), `apps/console/src/components/FloorEditor.tsx` (+ axe) |
| P3 — Guest menu, cart, ordering | not-started | no | — |
| P4 — Staff orders & table ops | not-started | no | — |
| P5 — Kitchen Display System | not-started | no | — |
| P6 — Call waiter & live floor map | not-started | no | — |
| P7 — Billing, split, tip, payments | not-started | no | — |
| P8 — Receipts & reviews | not-started | no | — |
| P9 — Wi-Fi, Rewards, Games | not-started | no | — |
| P10 — Admin completeness, reports, hardening | not-started | no | — |
| P11 — Launch readiness | not-started | no | — |

---

## 3. NEXT ACTION
Implement Phase P3 — Guest menu, cart, ordering:
1. Extend `packages/shared` with pure cart/deal pricing helpers and Zod schemas for `cart/items`, `cart/validate`, and `orders` (`submit`/`cancel`).
2. Extend `apps/api/src/plugins/idempotency.ts` for `request.guest` and `apps/api/src/routes/sync.ts` for guest room resync (`session:{id}`, `table:{id}`, `venue:{id}:menu`).
3. Implement `PUT /v1/guest/cart/items`, `DELETE /v1/guest/cart/items/:id`, `POST /v1/guest/cart/validate`, `POST /v1/guest/orders` (server-authoritative re-pricing, snapshot tax/allergens/name, atomic stock decrement, partial accept UX error, cooldown/limit checks, `order.submitted` outbox event), and `POST /v1/guest/orders/:id/cancel`.
4. Build mobile-first Next.js Guest PWA (`apps/guest`) for `/t/[tableCode]` landing, menu search/filter/allergen exclusion profile, customization drawer, shared realtime cart, live order stepper, and IndexedDB offline resilience.

---

## 4. IN-FLIGHT / UNCOMMITTED
- None (Phase P2 verified cleanly and committing on `main`).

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

---

## 11. TEST & PERF EVIDENCE
- **@tableflow/shared**: 7 test files, 30 unit + property tests — **99.73%** lines/stmts, **96.16%** branches, **100%** functions.
- **@tableflow/db**: 2 test files, 5 tests (1 unit + 4 real PG17 RLS/trigger/index integration tests).
- **@tableflow/api**: 4 test files, 17 tests (6 unit + 11 real PG17 integration tests) — **91.76%** lines/stmts, **76.11%** branches, **97.29%** functions. Public 45-item Spice & Co. menu payload verified `< 120 KB` gzipped; 20 parallel QR scans produce 1 active session.
- **@tableflow/console**: 1 test file, 4 tests (RBAC nav + Admin Menu Manager + SVG `FloorEditor` QR rotation + `axe-core` clean).
- **@tableflow/ui**, **@tableflow/guest**, **@tableflow/payments**, **@tableflow/email**, **@tableflow/games**, **@tableflow/worker**: all passing.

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
