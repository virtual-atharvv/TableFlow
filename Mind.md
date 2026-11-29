# Mind.md — TableFlow live state
_Last updated: 2026-11-29T21:55:00+05:30 · Agent/session: Adversarial-Verifier-04 · Scope: Steps 1–4_

## 0. TL;DR (3 lines max)
**Session 04 verified on real local stack:** guest bundle `157,478 -> 117,435 gz B` (`check-guest-bundle.mjs` CI gate), CDP Slow 4G + 4x CPU (`LCP 416ms`, `INP 40ms`, `CLS 0`), PG `LISTEN/NOTIFY` + `1s` fallback (`13.67 -> 1.33 idle qps`), `300`-sample confirm->KDS (`p95=231.04 ms` across `30` KDS sockets + `100` background guests), `60.5s` real wall-clock KDS recovery, and `T15 -> T16` cookie rotation with zero `localStorage` tokens.
**Phase status:** **P1, P2, P4, P5, P6, P8, P9 are `done` (VERIFIED)**; **P0, P3, P7 (reopened), P10, P11 are `in_progress`**.
**Host/env blockers (§8):** Docker daemon unavailable (`no new privileges` blocks `sudo`); `.env` lacks Stripe/Razorpay test keys & Resend key; offline sandbox lacks `stripe`, `razorpay`, `lighthouse`, and `@next/bundle-analyzer`.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Env, Auth, Catalog, QR"]
    P0["P0: PG17/Redis OK 🟡\nDocker daemon ⏸ (§8)"]
    P1["P1: Catalog/DST/86 ✅"]
    P2["P2: D10 Cookie/20-Scan ✅"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS"]
    P3["P3: 117KB gz / LCP 416ms 🟡\nLighthouse CLI ⏸ (§8)"]
    P4["P4: 300x Confirm 231ms p95 ✅"]
    P5["P5: Real 60.5s KDS Drop ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: Pulse 184ms/Section Auth ✅"]
    P7["P7: Split/HMAC Local OK 🟡\nReopened: Sandbox Keys/SDKs ⏸ (§8)"]
    P8["P8: EN+HI Snapshots/PDF/Review ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch"]
    P9["P9: Games/Sync/Rewards ✅"]
    P10["P10: Cov/CDP/LISTEN-NOTIFY 🟡\nMulti-IP k6 & ZAP/CodeQL ⏸ (§8)"]
    P11["P11: Restore 1.3s/.env.prod 🟡\nStaging Compose & Keys ⏸ (§8)"]
  end

  P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11

  style P0 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P1 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P2 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P3 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P4 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P5 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P6 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P7 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P8 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P9 fill:#15803d,color:#fff,stroke:#14532d,stroke-width:2px
  style P10 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P11 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
```

### Overall Progress Snapshot (Session 04 — Steps 1–4)
```text
  [in_progress] Step 1: Host lacks Docker daemon (`exit 1`); stopped per rule -> docs/verification/p0-docker-proof.md; P0 stays in_progress
  [done]        Step 2: P7 reopened (no sandbox keys/SDKs); P5 60.5s real wall-clock chaos passed (`60500ms`); D10 cookie rotation & zero localStorage token verified
  [done*]       Step 3: Guest JS 157,478 -> 117,435 gz B (`check-guest-bundle.mjs` CI gate) & CDP Slow 4G + 4x CPU LCP 416ms / INP 40ms / CLS 0 (*Lighthouse CLI absent -> P3 stays in_progress)
  [done]        Step 4: LISTEN/NOTIFY + 1s fallback cut idle DB xacts 13.67 -> 1.33 qps; 300-sample confirm->KDS p50=175.95ms, p95=231.04ms across 30 KDS + 100 guests
```

---

## 1. CURRENT STATE
- Active scope completed: Session 04 Steps 1–4 verified honestly against native PG `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`), with Docker and external sandbox gaps strictly kept `in_progress`.
- Session 04 changes landed & verified:
  1. **P0 audit** ([p0-docker-proof.md](docs/verification/p0-docker-proof.md)): Recorded exact host checks (`docker version` daemon error `exit 1`, `sudo` blocked by `no new privileges`) and `infra/docker-compose.yml` image divergence (`postgres:16-alpine` / `redis:7-alpine` / `minio` / `mailpit`). P0 kept `in_progress`.
  2. **P7 audit**: Confirmed empty Stripe/Razorpay/Resend env vars in `.env` and absent `stripe`/`razorpay` packages offline; reopened **P7** to `in_progress` until vendor SDK webhook verification + live sandbox capture execute (§8).
  3. **P5 60s wall-clock proof**: Added `apps/api/src/__tests__/kds-60s-chaos.integration.test.ts` proving real wall-clock `60,500 ms` KDS disconnection + `/v1/sync` recovery with zero missed or duplicate tickets.
  4. **D10 root fix**: `apps/api/src/routes/guest-sessions.ts` rotates/replaces `tf_guest` across tables and clears stale cookies on `202` gates; `apps/guest` removed all `localStorage` guest session token storage (§1.7) and fixed lazy `menuRoom` `/v1/sync` resync on reconnect; regression tests added in `qr-sessions.integration.test.ts` and `ui-flows.spec.ts` (`768ms`).
  5. **Guest bundle & Web Vitals** ([perf-honest.md](docs/verification/perf-honest.md)): Added zero-Zod `@tableflow/shared/client`, dynamic sheets + `socket.io-client`, SSR catalog pre-fetch in `apps/guest/src/app/t/[tableCode]/page.tsx`, and `scripts/check-guest-bundle.mjs` build gate (`157,478 -> 117,435 gz B`, CDP Slow 4G + 4x CPU `LCP=416 ms`, `INP=40 ms`, `CLS=0`).
  6. **LISTEN/NOTIFY + 300-sample benchmark**: Added migration `0004_outbox_notify`, rewrote `apps/api/src/realtime/outbox-publisher.ts` to `LISTEN tableflow_outbox` + `1000 ms` fallback + 10x100 batch drain, and proved `13.67 -> 1.33 qps` idle xact reduction + `n=300` confirm->KDS `p95=231.04 ms` in `scripts/bench-confirm-kds.mjs`.

---

## 2. PHASE LEDGER

| Phase | Status | §18 exit met? | Honest Fresh-Session Evidence (2026-11-29 Session 04) |
|---|---|---|---|
| **P0 — Foundation** | **in_progress** | partial | Native stack passes `build`, `typecheck`, `lint`, `pnpm test:coverage --force` (`shared 99.8/97.36`, `api 95.11/85.75`), `rls.integration.test.ts` (`4/4` `>=40` tables), `ALLOW_DEGRADED_REDIS=false`; **remaining**: run `docker compose -f infra/docker-compose.yml up -d` from zero on pinned PG16/Redis7/MinIO/Mailpit & remote CI (§8, [p0-docker-proof.md](docs/verification/p0-docker-proof.md)). |
| **P1 — Catalog & Admin basics** | **done** | **yes** | `catalog.integration.test.ts` (`2/2`: 45-item `< 120 KB gz`, ETag `304`, CRUD, 86 outbox WS), `catalog.test.ts` (`5/5` DST/overnight), and `ui-flows.spec.ts` (`1.6s`: Admin 86 -> Guest `'Sold out'` -> Restore) **VERIFIED**. |
| **P2 — Floor, Tables, QR, Sessions** | **done** | **yes** | `qr-sessions.integration.test.ts` (`3/3`: SVG sheet, tampered/rotated `403`, `20`-scan race, `T01 -> T02` `tf_guest` cookie rotation + `202` clear) and `ui-flows.spec.ts` (`FloorEditor` + `T15 -> T16` cookie rotation & zero `localStorage` token) **VERIFIED**. |
| **P3 — Guest menu, cart, ordering** | **in_progress** | partial | `check-guest-bundle.mjs` enforces `<= 150 KB gz` (**`117,435 gz B`** built vs `157,478 gz B` before), CDP Slow 4G + 4x CPU **`lcpMs=416, inpMs=40, cls=0, jsTransferBytes=117,340 B`**, plus `multi-context.spec.ts` & `resilience-and-guards.integration.test.ts`; **remaining**: standalone `lighthouse` CLI & `@next/bundle-analyzer` run on networked host (§8, [perf-honest.md](docs/verification/perf-honest.md)). |
| **P4 — Staff orders & table ops** | **done** | **yes** | `scripts/bench-confirm-kds.mjs` **`n=300, p50=175.95 ms, p95=231.04 ms, p99=292.06 ms, max=787.27 ms`** (`30` KDS sockets across stations, `100` concurrent background guest cart clients / `31,205` ops), `multi-context.spec.ts` (`p95=195 ms` + reject flow), and `staff-orders.integration.test.ts` (`2/2`) **VERIFIED**. |
| **P5 — Kitchen Display System** | **done** | **yes** | `kds-60s-chaos.integration.test.ts` real **`60,500 ms`** wall-clock KDS disconnection (`KDS_60S_WALL_CLOCK_OUTAGE_ELAPSED_MS=60500`, `60.79s`) + `/v1/sync` zero missed/duplicate recovery, `kds.integration.test.ts` (`1/1`), `KdsBoard.test.tsx`, and `multi-context.spec.ts` `(a)` **VERIFIED**. |
| **P6 — Call waiter & live floor map** | **done** | **yes** | `multi-context.spec.ts` `(c)` **`CALL_WAITER_PULSE_LATENCY_MS=184`** + Ack -> `'on the way'` and `service-requests.integration.test.ts` (`2/2`: coalescing, `30s` cooldown `429`, SLA escalation, `section_ids` floor visibility & `403` ack/resolve authZ) **VERIFIED**. |
| **P7 — Billing, split, tip, payments** | **in_progress** (reopened) | partial | Local checks pass (`bill.test.ts` `10,000` cases + `100%` branch, `billing.integration.test.ts` `4/4`, `multi-context.spec.ts` `(d)-(f)`); **reopened**: missing `stripe`/`razorpay` vendor SDK webhook verification helpers and empty `.env` test-mode keys (`STRIPE_*`, `RAZORPAY_*`) + `stripe listen --forward-to` sandbox capture (§8). |
| **P8 — Receipts & reviews** | **done** | **yes** | `packages/email/src/receipt.test.ts` (`3/3` EN/HI & tax/service-charge/rounding snapshots) and `receipts-reviews.integration.test.ts` (`1/1`: Hindi HTML + `%PDF-1.4`, bounce webhook, resend, non-gated Google link, `<=3` star manager alert) **VERIFIED** (live Resend sandbox key tracked in §8). |
| **P9 — Wi-Fi, Rewards, Games** | **done** | **yes** | `packages/games` (`5/5` determinism property tests), `engagement.integration.test.ts` (`2/2`: Wi-Fi gate, `/v1/sync` game reconnect, reward bill discount), `receipts-reviews.integration.test.ts` (idempotent points), and `ui-flows.spec.ts` (2-browser Tic-Tac-Toe WS) **VERIFIED**. |
| **P10 — Admin completeness, reports, hardening** | **in_progress** | partial | Enforced §1.5 coverage (`api 85.75% B`, `shared 97.36% B`), `0004_outbox_notify` (`13.67 -> 1.33 idle qps`), CDP Slow 4G/4x CPU Web Vitals, `axe-core` (`0` violations), and Arabic RTL **VERIFIED**; **remaining**: distributed multi-IP `k6-dining-flow.js` + 2h soak, standalone `lighthouse` CLI, and `CodeQL`/`Semgrep`/`ZAP` (§8). |
| **P11 — Launch readiness** | **in_progress** | partial | Backup/restore (`1300 ms` RTO), `.env.production.example` tracked, runbooks, alerts, & bundle CI gate verified; **remaining**: Docker Compose staging rehearsal with live Stripe/Razorpay/Resend sandbox keys + physical screen-reader QA (§8). |

---

## 3. NEXT ACTION
On a host with Docker Engine, sudo/root privileges, network access, and payment test keys (see exact setup in §8):
```bash
# 1. Start pinned Docker Compose stack (PG 16, Redis 7, MinIO, Mailpit) & verify P0 from zero
docker compose -f infra/docker-compose.yml up -d
DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate && DATABASE_URL="$DIRECT_DATABASE_URL" pnpm --filter @tableflow/db seed
ALLOW_DEGRADED_REDIS=false pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm test:coverage --force && pnpm --filter @tableflow/db test:integration && pnpm test:e2e

# 2. Install Stripe/Razorpay SDKs + @next/bundle-analyzer, switch payment tests to vendor webhook helpers, and capture sandbox webhook delivery (closes P7)
pnpm --filter @tableflow/payments add stripe razorpay
pnpm --filter @tableflow/guest add -D @next/bundle-analyzer
stripe listen --forward-to http://localhost:4000/v1/webhooks/payments/stripe

# 3. Run standalone Lighthouse CLI & distributed multi-IP k6 load/soak + security scans (closes P3, P10, P11)
npx lighthouse "http://localhost:3000/t/T01" --preset=perf --form-factor=mobile --throttling-method=simulate --output=json --output-path=docs/verification/lighthouse-t01.json
```
Update `docs/verification/p0-docker-proof.md`, `docs/verification/perf-honest.md`, `docs/verification/gap-report.md`, and close P0, P3, P7, P10, P11 in §2.

---

## 4. DECISIONS (ADR-lite)
| ID | Date | Decision | Why | Alternatives rejected |
|---|---|---|---|---|
| D1 | 2026-11-28 | Enforce PostgreSQL RLS with `FORCE ROW LEVEL SECURITY` + non-superuser `tableflow_app` role and `set_config('app.tenant_id', ..., true)` inside transactions | Superusers/owners bypass normal RLS; `is_local=true` prevents pool leakage | App-only `WHERE tenant_id = ?`; global `SET` |
| D2 | 2026-11-28 | Symlink `mind.md -> Mind.md` at repo root | Spec uses `Mind.md`, prompt references `mind.md`; single source avoids drift | Duplicate markdown files |
| D3 | 2026-11-28 | Use `jose` (HS256) + `@node-rs/argon2` (`m=65536, t=3, p=1`) + Node `crypto` AES-256-GCM/HMAC + RFC-6238 TOTP | Meets ASVS L2 & §12.2 parameters without custom crypto primitives | `bcrypt`/`scrypt` |
| D4 | 2026-11-28 | Support graceful Redis fallback (`ALLOW_DEGRADED_REDIS`) in `apps/api` and `apps/worker` | §14 requires REST continuity if Redis drops while production enforces strict `false` | Unconditional crash on transient Redis loss |
| D5 | 2026-11-28 | Commit refresh-token reuse family revocation before throwing `AppError` outside `withSystemDb` | Throwing inside `withSystemDb` triggers `ROLLBACK` and loses family revocation | Throwing inside transaction callback |
| D6 | 2026-11-29 | Maintain `scripts/with-local-stack.sh` for native PG 17.12 (`55432`) + Redis 7.4.2 (`6379`) local runs, while strictly forbidding it as P0 Docker proof | Lets offline sandbox execute real PG/Redis/E2E suites while keeping P0 honest | Mocking PG/Redis (§1.7 forbidden) or falsifying Docker proof |
| D7 | 2026-11-28 | Implement schedule evaluation with `Intl.DateTimeFormat` (`formatToParts`) in `packages/shared/src/catalog.ts` | Handles IANA timezones, overnight spans, and DST with zero extra deps | `moment`/`luxon` bundle bloat |
| D8 | 2026-11-28 | Lock `FOR UPDATE OF v` on `LEFT JOIN`ed `venues`/`venue_settings`, and neutralize CSV formula cells | PG forbids `FOR UPDATE` on nullable join sides; stops CSV spreadsheet injection | Unqualified `FOR UPDATE`; raw CSV cells |
| D9 | 2026-11-29 | Connect Socket.IO Redis adapter `pubClient`/`subClient` with `enableOfflineQueue: true` and explicit `await connect()` before `io.adapter(...)` | Avoids adapter `psubscribe()` startup crash under live Redis | Unawaited `duplicate()` |
| D10 | 2026-11-29 | **Revised (Session 04):** Rotate/replace `tf_guest` cookie in `guest-sessions.ts` on new table resolve (`200`), clear stale cookie on `202` host/code gates, eliminate `localStorage` guest tokens (`§1.7`), and **keep** `Authorization: Bearer` precedence in `auth.ts` for simultaneous multi-tab contexts | Root bug in single-browser `T01 -> T02` switching was stale cookie/localStorage reuse; however `Bearer` precedence remains necessary when two tabs (`T01` & `T02`) stay open concurrently sharing one cookie jar (`multi-context.spec.ts`) | Dropping `Bearer` precedence (breaks concurrent multi-tab flows); storing tokens in `localStorage` (§1.7 violation) |
| D11 | 2026-11-29 | Key Guest Socket.IO `useEffect` on primitives, rotate `pendingPayIdemRef` on `4xx`, filter paid lines | Prevents WS churn, `409` idempotency lockout, and double-pay UI failures | Object deps; static idempotency keys |
| D12 | 2026-11-29 | **Superseded (outbox portion):** Replace `50 ms` outbox polling in `OutboxPublisher` with PostgreSQL `LISTEN tableflow_outbox` (`0004_outbox_notify` statement trigger) + `1000 ms` fallback poll + up to 10x100 batch draining; keep live cart HTTP attempt before offline queueing | `50 ms` idle polling generated `13.67 DB xacts/sec` idle waste; `LISTEN/NOTIFY` + `1s` fallback cuts idle DB traffic **~10.3x** to `1.33 xacts/sec` while keeping `n=300` confirm->KDS `p95=231.04 ms` | `50 ms` busy polling (`D12` original) |
| D13 | 2026-11-29 | Cache public venue/menu snapshots in Redis (`3s` TTL + atomic invalidation) with `cache: 'no-store'` guest WS refetches & `menuRoom` resync | Cuts 600-VU catalog read p95 while preserving instant 86 sync across lazy WS connects | Uncached PG scans |
| D14 | 2026-11-29 | Join `game:${roomId}` rooms and subscribe to `game.*` events in `GuestDiningApp.tsx` | Pushes real-time opponent game state without manual polling | Polling |
| D15 | 2026-11-29 | Require fresh post-edit command outputs pasted into `docs/verification/` before marking any criterion `VERIFIED` | Prevents stale ledger claims from drifting from repo truth | Trusting historical docs |
| D16 | 2026-11-29 | Drain in-flight `OutboxPublisher.flushOnce()` and `UNLISTEN` cleanly in `stop()` before `io.close()`/`closeAdapter()` | Prevents teardown `Connection is closed` / leaked pool client crashes | Swallowing shutdown errors |
| D17 | 2026-11-29 | Enforce waiter `memberships.section_ids` authorization in `service-requests.ts` when non-empty | Meets §8 F7 section scoping without breaking unassigned tables or manager roles | Altering JWT actor schema |
| D18 | 2026-11-29 | Add zero-Zod `@tableflow/shared/client`, split guest modals via `next/dynamic`, lazy-load `socket.io-client`, pre-fetch catalog SSR in `/t/[tableCode]/page.tsx`, and gate guest build at `<= 150 KB gz` (`scripts/check-guest-bundle.mjs`) | Cuts initial JS `157,478 -> 117,435 gz B` and fixes Slow 4G + 4x CPU `LCP` (`2236 ms -> 416 ms`) without dropping features | Importing full `@tableflow/shared` (`zod`) client-side; client-only skeleton blocking LCP |

---

## 5. ASSUMPTIONS (made because the spec was silent)
- A1: Host runs Debian `6.12.63+deb13-amd64`, Node `v22.23.5`, pnpm `9.15.4`, PG `17.12`, Redis `7.4.2`, Chromium + WebKit. Docker daemon & `sudo` are disabled (`no new privileges`); offline environment has no npm registry access.
- A2: `tableflow_app` (`NOSUPERUSER NOBYPASSRLS`) handles runtime traffic via `DATABASE_URL`; `DIRECT_DATABASE_URL` (`tableflow`) runs migrations/seeds.
- A3: Integration/benchmark scripts archive test tenants (`status='archived'`) or close test sessions instead of deleting append-only `audit_logs`/`order_events` rows protected by triggers.

---

## 6. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |
|---|---|---|---|---|
| I1 | Medium | Docker Engine daemon absent on non-root sandbox (`sudo` blocked by `no new privileges`) | `docker version` / `sudo -n true` | Run §8 Docker setup on host/CI; closes P0 |
| I2 | Medium | `stripe` & `razorpay` SDKs and test-mode `.env` keys absent (`PAYMENT_PROVIDER_DEFAULT=mock`) | `grep STRIPE .env` / `ls node_modules/stripe` | Install SDKs & run `stripe listen --forward-to` per §8; closes P7 |
| I3 | Low | Standalone `lighthouse` CLI & `@next/bundle-analyzer` missing offline; Firefox blocked by `ENOSYS` | `ls node_modules/.bin/lighthouse` | Run §8 networked checks on host/CI; closes P3/P10 |

---

## 7. BACKLOG (deferred work, each guarded by a feature flag)
- B1: Hardware ESC/POS network socket implementation beyond `PrinterAdapter` boundary.
- B2: Production live Stripe/Razorpay credentials beyond sandbox test keys (`PAYMENT_PROVIDER_DEFAULT`).

---

## 8. HUMAN ACTIONS NEEDED
- [ ] **Install & start Docker Engine + Compose & verify P0 from zero** (requires host root/`sudo` outside sandbox):
  ```bash
  sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"
  # Re-login / newgrp docker, then run:
  docker compose -f infra/docker-compose.yml up -d
  ALLOW_DEGRADED_REDIS=false pnpm db:migrate && pnpm --filter @tableflow/db seed
  ALLOW_DEGRADED_REDIS=false pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm test:coverage --force && pnpm --filter @tableflow/db test:integration && pnpm test:e2e
  ```
- [ ] **Install vendor payment SDKs (`stripe`, `razorpay`), supply sandbox credentials, and run live test-mode webhook capture (reopened P7 & P8/P11)**:
  ```bash
  pnpm --filter @tableflow/payments add stripe razorpay
  # Populate .env (never commit) with:
  #   STRIPE_SECRET_KEY=sk_test_...
  #   STRIPE_WEBHOOK_SECRET=whsec_...
  #   RAZORPAY_KEY_ID=rzp_test_...
  #   RAZORPAY_KEY_SECRET=...
  #   RAZORPAY_WEBHOOK_SECRET=...
  #   RESEND_API_KEY=re_...
  # Replace hand-rolled test HMAC helpers in payments.test.ts / billing.integration.test.ts with:
  #   stripe.webhooks.generateTestHeaderString(...) and validateWebhookSignature(...)
  stripe listen --forward-to http://localhost:4000/v1/webhooks/payments/stripe
  ```
- [ ] **Install & run standalone Lighthouse + `@next/bundle-analyzer` + Firefox E2E (networked host / CI — closes P3/P10)**:
  ```bash
  pnpm --filter @tableflow/guest add -D @next/bundle-analyzer
  pnpm --filter @tableflow/e2e exec playwright install chromium firefox webkit
  npx lighthouse "http://localhost:3000/t/T01" --preset=perf --form-factor=mobile --throttling-method=simulate --output=json --output-path=docs/verification/lighthouse-t01.json
  ```
- [ ] **Multi-IP k6 load/soak, CI security scans, & device QA (closes P10/P11)**: run `CodeQL`/`Semgrep`/`ZAP`, distributed multi-IP `k6 run tests/load/k6-dining-flow.js` (with `K6_QR_SIG`), and physical VoiceOver/TalkBack device checks; configure `google_place_id` per pilot venue.

---

## 9. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [ ] **Money & Accounting**: `100%` branch on `money.ts` & `bill.ts`, `10,000` fuzz cases, `Promise.all` concurrent-claim race `[200, 409]`, webhook replay/out-of-order, reconciler, and Playwright `(d)-(f)` pass locally; **pending (P7 reopened)**: vendor `stripe`/`razorpay` SDK webhook helpers & live sandbox keys (`§8`).
- [x] **Security**: `FORCE ROW LEVEL SECURITY` verified across all `>=40` tenant tables, append-only triggers on `audit_logs`/`order_events`/`loyalty_ledger`, price-tamper rejection, D10 cookie rotation + zero `localStorage` guest tokens (`§1.7`), and waiter `section_ids` authZ verified.
- [ ] **Reliability & Ops**: Backup/restore (`1300 ms` RTO), strict `ALLOW_DEGRADED_REDIS=false` pub/sub, real `60.5s` wall-clock KDS drop recovery, `LISTEN/NOTIFY` outbox (`13.67 -> 1.33 idle qps`), and `300`-sample confirm->KDS (`p95=231.04 ms`) pass; **pending**: Docker Compose rehearsal (`P0`/`P11` `§8`), multi-IP `k6` soak (`P10` `§8`).
- [ ] **Quality & Accessibility**: Build/typecheck/lint/`test:coverage` (`api 85.75% B`, `shared 97.36% B`), `7`-test Playwright E2E (`40.6s`), `117,435 gz` bundle gate, CDP Slow 4G/4x CPU Web Vitals (`LCP 416ms`, `INP 40ms`, `CLS 0`), Chromium `axe-core` (`0`), Arabic RTL, EN/HI snapshots pass; **pending**: standalone `lighthouse` CLI, Firefox `ENOSYS` host run, physical SR QA (`§8`).
- [x] **Docs & Tracked Configs**: `.gitignore` tracks `.env.production.example` while ignoring `.env`; [p0-docker-proof.md](docs/verification/p0-docker-proof.md), [perf-honest.md](docs/verification/perf-honest.md), and [gap-report.md](docs/verification/gap-report.md) contain verbatim Session 04 outputs.

---

## 10. API / EVENT / SCHEMA CHANGELOG
- `2026-11-28`: P0–P11 initial build commits (`919f32c`..`c647c52`).
- `2026-11-29`: Adversarial verification Sessions 01–03 (`7aaf35b`..`b020b80`).
- `2026-11-29 (Session 04)`:
  - `packages/db/prisma/migrations/0004_outbox_notify/migration.sql` + `apps/api/src/realtime/outbox-publisher.ts`: PostgreSQL `LISTEN tableflow_outbox` + `1000 ms` fallback + 10x100 batch draining.
  - `apps/api/src/routes/guest-sessions.ts` + `apps/guest/src/lib/guest-api.ts` + `apps/guest/src/components/GuestDiningApp.tsx`: D10 `tf_guest` cookie rotation/`202` clear, removed `localStorage` guest tokens, fixed lazy `menuRoom` resync, added SSR catalog pre-fetch (`apps/guest/src/app/t/[tableCode]/page.tsx`).
  - `packages/shared/src/client.ts` + `scripts/check-guest-bundle.mjs`: zero-Zod browser helpers + `< 150 KB gz` guest build CI gate.
  - `apps/api/src/__tests__/kds-60s-chaos.integration.test.ts` + `apps/e2e/src/a11y-rtl-perf.spec.ts` + `apps/e2e/src/ui-flows.spec.ts` + `scripts/bench-confirm-kds.mjs`: real 60.5s wall-clock KDS drop test, CDP Slow 4G/4x CPU Web Vitals test, D10 cookie-rotation E2E, and 300-sample Confirm->KDS benchmark.

---

## 11. TEST & PERF EVIDENCE (Session 04 — 2026-11-29 21:52 IST)
- `pnpm db:migrate` (`0004_outbox_notify`), `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test:coverage --force` (`16/16`), `@tableflow/db test:integration` (`4/4` in `212ms`) — exit `0`:
  - `@tableflow/shared`: `12` files / `45` tests — `99.8%` L / `97.36%` B / `100%` F (`money.ts`, `bill.ts`, `i18n.ts`, `id.ts`, `state-machines/**` `100%`).
  - `@tableflow/api` (post-final-edit run): `19` files / `51` tests — `95.11%` L / **`85.75%` B** / `97.05%` F (`KDS_60S_WALL_CLOCK_OUTAGE_ELAPSED_MS=60500`).
  - `@tableflow/guest` (post-final-edit run): `4` files / `7` tests — `75.25%` L / `75.04%` B / `71.42%` F; `check-guest-bundle.mjs`: `407974 raw bytes, 117435 gz bytes (budget <= 153600 gz bytes)`.
  - `@tableflow/ui` (`3` tests `100%`), `@tableflow/db` (`5` unit `98.93%` L / `84.21%` B; `4` RLS integration), `@tableflow/payments` (`4` tests `99.73%` L / `78.44%` B), `@tableflow/games` (`5` tests `88.65%` L / `83.07%` B), `@tableflow/email` (`6` tests `93.22%` L / `92.55%` B), `@tableflow/console` (`12` tests `88.1%` L / `72.21%` B), `@tableflow/worker` (`5` tests `88.49%` L / `87.71%` B).
- `pnpm test:e2e` (post-final-edit run, `7 passed (40.6s)`):
  - `GUEST_THROTTLED_PERF_METRICS {"ttfbMs":150,"domContentLoadedMs":417,"fcpMs":416,"lcpMs":416,"inpMs":40,"cls":0,"jsTransferBytes":117340,"scriptCount":4}` (CDP Slow 4G + 4x CPU).
  - `CONFIRM_TO_KDS_LATENCY_MS samples=[123,195,107,103,118] p50=118 p95=195`, `CALL_WAITER_PULSE_LATENCY_MS=184`.
  - `T15 -> T16` cookie-rotation / zero-`localStorage`-token E2E: `768ms`.
- `node scripts/bench-confirm-kds.mjs` (post-`OutboxPublisher` edit):
  - `IDLE_DB_XACT_RATE legacy_50ms_qps=13.67 (ticks=59) listen_notify_1s_qps=1.33 listening=true fallback_ms=1000`
  - `STATISTICAL_CONFIRM_TO_KDS {"n":300,"p50":175.95,"p95":231.04,"p99":292.06,"max":787.27,"kdsClients":30,"backgroundGuestClients":100,"backgroundCartOps":31205}`

---

## 12. COMMANDS CHEATSHEET
```bash
PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$HOME/.local/bin:$PATH" ./node_modules/.bin/pnpm build
NEXT_PUBLIC_API_URL=http://localhost:4000 VITE_API_URL=http://localhost:4000 ./scripts/with-local-stack.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" ./node_modules/.bin/pnpm db:migrate && ./node_modules/.bin/pnpm test:coverage --force && ./node_modules/.bin/pnpm --filter @tableflow/db test:integration && node scripts/bench-confirm-kds.mjs && ./node_modules/.bin/pnpm test:e2e'
```
