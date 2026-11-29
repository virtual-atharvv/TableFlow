# Mind.md — TableFlow live state
_Last updated: 2026-11-29T07:47:00+05:30 · Agent/session: Adversarial-Verifier-01 · Step: Step 2 Gap Audit Complete (Reopened Phases P0–P11)_

## 0. TL;DR (3 lines max)
**ADVERSARIAL AUDIT REOPENED PHASES P0–P11**: Step 1 got native PostgreSQL `17.12`, Redis `7.4.2`, Node `v22.23.5`, `k6 v2.4.0`, and Playwright (`chromium`/`firefox`/`webkit`) working (`7aaf35b`), fixing a live Socket.IO Redis adapter connection bug and proving cross-instance pub/sub + rate limits (`ALLOW_DEGRADED_REDIS=false`).
**CRITICAL GAPS EXPOSED**: Root `pnpm test:coverage` FAILS `@tableflow/shared` (`93.18%` branches < `95%`; `money.ts` `94.87%`, `bill.ts` `93.02%`), `@tableflow/api` sits at `75.81%` branches (`vitest.config.ts` loosened to `75` vs §1.5 `85%`), `apps/console` (`App.tsx`) has **zero API/WS wiring** (local React state only), and zero Playwright E2E / RTL DOM / real contrast `axe` / DB-pause / live k6 runs exist yet.
Docker Engine (`docker.io`) cannot be installed cleanly here without `sudo` password (logged under §9 Human Actions Needed); native PG 17.12 + Redis 7.4.2 run full stack locally via `scripts/with-local-stack.sh`.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Infra, Auth, Catalog, QR (REOPENED ⚠️)"]
    P0["P0: Real Redis+PG Stack ✅\nCoverage/RLS triggers gap ❌"]
    P1["P1: API Menu/Seed ✅\nConsole UI disconnected ❌"]
    P2["P2: 20-Scan/QR/Modes ✅\nAdmin Floor UI disconnected ❌"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS (REOPENED ⚠️)"]
    P3["P3: Guest API ✅\nE2E/Lighthouse/Tamper gap ❌"]
    P4["P4: Confirm Lock ✅\nConsole Orders UI local-only ❌"]
    P5["P5: KDS API ✅\n60s Chaos/KDS UI local-only ❌"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close (REOPENED ⚠️)"]
    P6["P6: ServiceReq API ✅\nFloor WS UI disconnected ❌"]
    P7["P7: Billing API ✅\nmoney/bill <100% br & UI gap ❌"]
    P8["P8: Email/Worker ✅\nWorker cov & E2E flow gap ❌"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch (REOPENED ⚠️)"]
    P9["P9: Games/Loyalty API ✅\n30s disconnect E2E gap ❌"]
    P10["P10: API <85% br ❌\nContrast axe/RTL/k6/Chaos gap ❌"]
    P11["P11: Restore 702ms ✅\nDocker sudo/.gitignore/E2E gap ❌"]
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
Verification Audit Status (Steps 1-2 Complete; Steps 3-4 Executing):
  [✓] Step 1: Real Stack (Node 22 + PG 17.12 + Redis 7.4.2 + ALLOW_DEGRADED_REDIS=false + Adapter Proof) -> env-proof.md
  [✓] Step 2: Honest Gap Audit & Reopened Phase Ledger -> docs/verification/gap-report.md
  [ ] Step 3: Enforce §1.5 Coverage Thresholds & Close Branch / Chaos / RLS Gaps
  [ ] Step 4: Live Console API/WS Wiring + 4-Context Playwright apps/e2e + .gitignore fix
```

---

## 1. CURRENT STATE
- Active work: `Verification Step 2 complete` -> starting `Step 3 (Coverage & Chaos Hardening)`
- Verified green baseline on real PG 17.12 + Redis 7.4.2 (`ALLOW_DEGRADED_REDIS=false`): `build`/`typecheck`/`lint` (`0`), `pnpm test:unit` (`78` unit tests across `25` files), `@tableflow/db` RLS (`4/4`), `@tableflow/api` (`35/35` across `13` files including cross-instance Socket.IO Redis adapter `3/3`).
- Failing gates right now: `@tableflow/shared` `pnpm test:coverage` (`93.18%` branches < `95%`), `@tableflow/api` branches `75.81%` (config loosened to `75` vs §1.5 `85%`), no `test:coverage` scripts on 8 satellite/UI packages, no `apps/e2e` Playwright suite, disconnected Console UI (`App.tsx`).

---

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Honest Audit Status & Evidence (`docs/verification/gap-report.md`) |
|---|---|---|---|
| P0 — Foundation | in_progress (reopened) | no | Redis adapter fixed & cross-instance pub/sub + rate-limit proved (`7aaf35b`, `docs/verification/env-proof.md`); **REOPENED** due to `@tableflow/shared` failing `95%` branches (`93.18%`), `api` branches `75.81% < 85%`, missing `order_events`/`loyalty_ledger` trigger tests & dynamic `UPDATE`/`DELETE` RLS sweep, and Docker daemon missing (`sudo` needed). |
| P1 — Catalog & Admin basics | in_progress (reopened) | no | Public menu `<120 KB gz`, ETag 304, seed & 86 WS API event pass; **REOPENED** because `apps/console` Menu UI has zero API wiring and `catalog.ts` (`89.09%`) / `admin-catalog.ts` (`65.45%`) need branch coverage. |
| P2 — Floor, Tables, QR, Sessions | in_progress (reopened) | no | 20-scan race, tamper 403, rotation, join modes, SVG sheet & idle expiry pass in API; **REOPENED** because `FloorEditor` lacks API wiring and `admin-floor.ts` branches sit at `62.22%`. |
| P3 — Guest menu, cart, ordering | in_progress (reopened) | no | API shared cart/idempotency/stock/cancel pass (`2/2`); **REOPENED** due to missing Playwright 2-phone E2E, missing explicit client price-tamper test, and unexecuted Lighthouse runtime audit on `/t/[tableCode]`. |
| P4 — Staff orders & table ops | in_progress (reopened) | no | API double-confirm lock & `<500ms` inject->outbox pass (`2/2`); **REOPENED** because Console `/orders` (`StaffOrdersInbox`) has zero API/WS wiring and no browser confirm->KDS latency measurement exists. |
| P5 — Kitchen Display System | in_progress (reopened) | no | API station lifecycle/isolation pass (`1/1`); **REOPENED** because `kds.integration.test.ts` lacks a real 60s drop chaos test, Console `KdsBoard` has zero API/WS wiring, and `kds.ts` sits at `67.07%` branches. |
| P6 — Call waiter & live floor map | in_progress (reopened) | no | API request coalescing/SLA/WS pass (`1/1`); **REOPENED** because Console `FloorEditor` is disconnected local state and `service-requests.ts` sits at `73.84%` branches. |
| P7 — Billing, split, tip, payments | in_progress (reopened) | no | `10k` property test + API claims/webhooks/reconciler/refunds pass (`4/4`); **REOPENED** because `money.ts` (`94.87%`) & `bill.ts` (`93.02%`) fail §1.5 **`100%` branch** rule, `billing.ts` (`76.95%`) / `billing-sync.ts` (`71.59%`) fail `85%`, Cashier UI disconnected, and split-by-item E2E missing. |
| P8 — Receipts & reviews | in_progress (reopened) | no | Email EN/HI+PDF, worker backoff (`2/2`), API receipts/reviews (`1/1`) pass; **REOPENED** due to unmeasured worker coverage (`@vitest/coverage-v8` absent) and unexercised browser payment->receipt->review flow. |
| P9 — Wi-Fi, Rewards, Games | in_progress (reopened) | no | Pure engines (`5/5`) + API engagement/games (`2/2`) pass; **REOPENED** due to `engagement.ts` (`71.92%` branches) missing 30s forfeit/timeout & error branches. |
| P10 — Admin completeness, reports, hardening | in_progress (reopened) | no | Admin deals/CSV/RBAC/IDOR API pass (`2/2`); **REOPENED** because `api` branches `75.81% < 85%`, `axe-core` disabled `color-contrast` in jsdom only, RTL DOM rendering missing, k6 scripts never ran live, and Redis-down/DB-pause mid-run drills missing. |
| P11 — Launch readiness | in_progress (reopened) | no | PG restore (`702ms`), runbooks, alert rules done; **REOPENED** because `.gitignore` hides `.env.production.example`, Docker compose unexecuted (`sudo` needed), Playwright E2E gate absent in CI. |

---

## 3. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [ ] **Money & Accounting**: `10k` `fast-check` runs & API webhook/reconciler pass, **pending** closing `money.ts` (`94.87%`) and `bill.ts` (`93.02%`) to `100%` branch coverage + Playwright split/fail-retry/409 E2E.
- [ ] **Security**: `FORCE ROW LEVEL SECURITY` SELECT isolation passes, **pending** testing `order_events`/`loyalty_ledger` append-only triggers + dynamic cross-tenant `UPDATE`/`DELETE` + explicit price-tamper test.
- [ ] **Reliability & Ops**: Backup/restore (`702 ms`) and live cross-instance Redis pub/sub (`ALLOW_DEGRADED_REDIS=false`) pass, **pending** mid-flight Redis-down recovery drill, DB-pause error drill, and 60s KDS drop test.
- [ ] **Quality & Accessibility**: `build`/`typecheck`/`lint`/`test:unit` pass, **pending** closing `shared` (`>= 95%`), `api` (`>= 85%` branches), UI/package coverage (`>= 70%`), real browser contrast `axe-core`, RTL DOM smoke, and live k6/Lighthouse runs.
- [ ] **Docs & Tracked Configs**: `.gitignore` fix needed for `.env.production.example`; `env-proof.md` & `gap-report.md` created.
- [ ] **External/Host-Dependent Rehearsal (see §9)**: Docker Engine + Compose daemon (requires `sudo` password), live Stripe/Razorpay test webhooks, physical VoiceOver/TalkBack check.

---

## 4. NEXT ACTION
Execute **Step 3**: update `packages/shared/vitest.config.ts` (enforce 95% global + 100% globs on `money.ts`, `bill.ts`, `state-machines/**`) and `apps/api/vitest.config.ts` (enforce 85% branches), add coverage scripts to satellite/UI packages, and close all uncovered branches + chaos/RLS/price-tamper gaps until `pnpm test:coverage` and all integration tests pass strictly.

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

---

## 6. ASSUMPTIONS (made because the spec was silent)
- A1: Verification host runs Debian 13 (`trixie`), Node `v22.23.5` (via `nvm`), pnpm `9.15.4`, PostgreSQL `17.12`, Redis `7.4.2`, `k6 v2.4.0`, and Playwright browsers (`chromium`, `firefox`, `webkit`). Docker Engine cannot be started without `sudo` password.
- A2: `tableflow_app` runtime DB role (`NOSUPERUSER NOBYPASSRLS`) is created during DB migration when privileged; tests use `DIRECT_DATABASE_URL` for setup/migrations and `DATABASE_URL` (`tableflow_app`) for runtime queries.
- A3: Integration tests archiving test tenants update `tenants.status = 'archived'` instead of hard-deleting `tenants`, preserving append-only `audit_logs` immutability triggers.

---

## 7. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | High | `apps/console` (`App.tsx`) only mutates local React `useState` arrays and does not call `apps/api` or subscribe to Socket.IO | Open `/orders` or `/kds` against running API | Step 4: wire real Console API client + Socket.IO + auth session |
| I2 | High | `@tableflow/shared` (`93.18%` br) fails 95% threshold; `money.ts` (`94.87%`) & `bill.ts` (`93.02%`) < 100%; `apps/api` branches `75.81%` < 85% | `./node_modules/.bin/pnpm test:coverage` | Step 3: add missing branch tests and enforce strict thresholds |
| I3 | Medium | Docker Engine (`docker.io`) daemon absent on non-root host (`sudo` requires password) | `which docker` / `sudo -n true` | Host admin action logged in §9; local native stack via `with-local-stack.sh` |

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
- `2026-11-29`: Step 1 (`7aaf35b`) fixed live Socket.IO Redis adapter pub/sub client initialization & teardown in `apps/api/src/realtime/gateway.ts` / `app.ts` and `RedisManager.checkHealth()` recovery in `apps/api/src/lib/redis.ts`; added cross-instance proof (`redis-adapter.integration.test.ts`), `scripts/with-local-stack.sh`, and [docs/verification/env-proof.md](docs/verification/env-proof.md).
- `2026-11-29`: Step 2 completed adversarial audit in [docs/verification/gap-report.md](docs/verification/gap-report.md) and reopened P0–P11 pending Step 3 & Step 4 remediation.

---

## 11. TEST & PERF EVIDENCE
- **@tableflow/shared**: `12` files, `44` tests (`bill` 10k `fast-check`, `money` 2k `fast-check`, `deals` 500 `fast-check`). Coverage **FAILING**: `98.60%` lines, **`93.18%` branches (< 95%)** (`money.ts` `94.87%`, `bill.ts` `93.02%`).
- **@tableflow/api**: `13` files, `35` tests (`6` unit + `29` integration on PG 17.12 + Redis 7.4.2, `ALLOW_DEGRADED_REDIS=false` incl. `3/3` cross-instance Socket.IO adapter tests) — **`91.78%` lines / `75.81%` branches (< 85% §1.5 target) / `96.74%` funcs**.
- **@tableflow/db**: `2` files, `5` tests (`1` unit + `4` PG 17.12 RLS/trigger/index integration tests).
- **Other packages (`test:unit` pass, coverage not yet configured)**: `@tableflow/console` (`9/1`), `@tableflow/games` (`5/2`), `@tableflow/guest` (`3/2`), `@tableflow/email` (`3/2`), `@tableflow/payments` (`3/1`), `@tableflow/ui` (`2/1`), `@tableflow/worker` (`2/2`).
- **Backup & Restore Drill (`scripts/backup-restore-drill.sh`)**: Executed on real PG 17.12 (`6,041,101 B` SQL dump -> fresh DB restore -> `58` RLS policies + `3` append-only triggers verified in **`702 ms`** RTO).

---

## 12. COMMANDS CHEATSHEET
```bash
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm build
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm typecheck
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm lint
./scripts/with-local-stack.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && ./node_modules/.bin/pnpm --filter @tableflow/db seed && ./node_modules/.bin/pnpm test:unit && ./node_modules/.bin/pnpm --filter @tableflow/db test:integration && ./node_modules/.bin/pnpm --filter @tableflow/api test:coverage'
./scripts/with-local-stack.sh ./scripts/backup-restore-drill.sh
./scripts/with-local-stack.sh ./node_modules/.bin/pnpm --filter @tableflow/api openapi:export
```
