# Mind.md — TableFlow live state
_Last updated: 2026-11-30T07:13:00+05:30 · Agent/session: Adversarial-Verifier-05 · Scope: Steps 1–4 & Host Kit_

## 0. TL;DR (3 lines max)
**Session 05 verified offline (`ALLOW_DEGRADED_REDIS=false`, PG 17.12, Redis 7.4.2):** built one-shot [host-verify.sh](scripts/host-verify.sh) (`C01`–`C16`), exhaustive `62`-table PG RLS (`58` forced + `4` allowlisted) & `112`-route × `10`-actor (`1,120`-cell) OpenAPI authz enforcement, `0005_outbox_partial_idx` (`3×300` Confirm->KDS `p95=227.08–241.97 ms`), HTTP security/CSP-nonce/413/stored-XSS/cache-isolation checks, and enforced floors (`payments 92.12% B`, `console 76.58% B`, `guest 84.45% L / 80.33% B`, `api 95.62% L / 87.61% B`, `shared 99.8% L / 97.36% B`).
**Phase status:** **P1, P2, P4, P5, P6, P8 are `done` (VERIFIED)**; **P0, P3, P7, P9 (reopened on `F6.A2` 30s forfeit), P10, P11 are `in_progress`**.
**Next step is human host execution:** this offline non-root sandbox lacks Docker daemon, `sudo`, npm registry, and live sandbox payment keys; run `./scripts/host-verify.sh` on a networked Kali host and return `docs/verification/host-run/<UTC-timestamp>/`.

---

## PROJECT PROGRESS GRAPH

```mermaid
flowchart LR
  subgraph Foundation["Phase P0-P2: Env, Auth, Catalog, QR"]
    P0["P0: PG17/Redis OK 🟡\nDocker Host C01-C05 ⏸"]
    P1["P1: 150-Item 9KB gz/86 ✅"]
    P2["P2: Cookie/20-Scan/Audit ✅"]
  end

  subgraph OrderingFlow["Phase P3-P5: Guest → Staff → KDS"]
    P3["P3: 117KB gz/LCP 412ms 🟡\nLighthouse C06 ⏸"]
    P4["P4: 3x300 Confirm <=242ms ✅"]
    P5["P5: 60.5s Drop + Partial Idx ✅"]
  end

  subgraph ServiceMoney["Phase P6-P8: Floor, Pay, Close"]
    P6["P6: 20x Pulse p95<1s/AuthZ ✅"]
    P7["P7: 92.1% B/Contracts 🟡\nReopened: Sandbox C14 ⏸"]
    P8["P8: EN+HI PDF/XSS-Safe/Rev ✅"]
  end

  subgraph PolishLaunch["Phase P9-P11: Engage & Launch"]
    P9["P9: Sync/Rewards OK 🟡\nReopened: F6.A2 30s Forfeit"]
    P10["P10: 112x10 AuthZ/CSP/62 RLS 🟡\nC07-C12 Host Scans ⏸"]
    P11["P11: Host Kit C01-C16 🟡\nProd Staging C15-C16 ⏸"]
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
  style P9 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P10 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
  style P11 fill:#d97706,color:#fff,stroke:#78350f,stroke-width:2px
```

### Overall Progress Snapshot (Session 05)
```text
  [done]  Step 1 (Host Kit):      scripts/host-verify.sh (C01-C16) + scripts/test-host-verify.sh offline harness (7b75f5e)
  [done]  Step 2 (RLS + AuthZ):   62 PG public tables classified (58 RLS-forced, 4 allowlisted) + 112x10 OpenAPI authz matrix; 2 real bugs fixed (0f2e15a)
  [done]  Step 4 (Perf+Cov+Audit): 0005_outbox_partial_idx (3x300 p95=234.86/241.97/227.08ms), 150KB gate (117,467 gz B), enforced coverage floors, 15-item spot audit (bf5c5a9..0b0bf6e)
  [done]  Step 3 (Sec+Cache+Pay): CSP nonces + HSTS + Permissions-Policy + 413 fix, XSS/cache isolation tests, scripts/payments-sandbox-check.ts (3e3e7e9, 0385f87)
```

---

## 1. CURRENT STATE
- Session 05 completed all offline-executable adversarial checks on native PostgreSQL `17.12` + Redis `7.4.2` (`ALLOW_DEGRADED_REDIS=false`), fixed real bugs uncovered during testing, and packaged all Docker/networked/live-key checks into `scripts/host-verify.sh`:
  1. **Step 1 — Host Kit** (`scripts/host-verify.sh`, `scripts/lib/host_common.sh`, `scripts/lib/host_checks.sh`, `scripts/lib/two-instance-ws-check.mjs`, `scripts/test-host-verify.sh`): Automates `C01`–`C16` with Debian/Kali preflight hints, `--list`, `--only <id>`, `--clean`, `SOAK=1`, and strict `PASS | FAIL | SKIPPED_TOOL_MISSING | SKIPPED_NO_KEYS` status semantics (`SKIPPED*` = `UNVERIFIED`).
  2. **Step 2 — Exhaustive RLS & OpenAPI Authorization Matrix** ([rls-classification.md](docs/verification/rls-classification.md), [authz-matrix.md](docs/verification/authz-matrix.md)): Classifies all `62` `pg_catalog` `public` tables (`58` RLS-forced, `4` allowlisted) and tests all `112` OpenAPI routes × `10` actors (`1,120` cells). Fixed cross-tenant `?venueId` acceptance in `admin-catalog.ts` / `admin-floor.ts` and IDOR on cross-table solo game rooms / non-participant moves in `engagement.ts`.
  3. **Step 4 — Outbox Partial Index, 3x Bench, Coverage Floors & 15-Item Spot Audit** ([spot-audit.md](docs/verification/spot-audit.md)): Added `0005_outbox_partial_idx` + `LIMIT 500` batching + pooled `DATABASE_URL` warning + `pg_terminate_backend` `<= 5s` reconnect proof (`outbox-resilience.integration.test.ts`); lowered bundle CI gate to `150,000 gz B` (`117,467 gz B` measured); fixed Stripe/Razorpay `payment_id`/`bill_id`/`venue_id` metadata contract & enforced config coverage floors across `@tableflow/payments` (`92.12% B >= 90%`), `@tableflow/console` (`76.58% B >= 75%`), `@tableflow/guest` (`84.45% L / 80.33% B >= 80%`), `@tableflow/api` (`95.62% L / 87.61% B >= 85%`), `@tableflow/shared` (`99.8% L / 97.36% B >= 95%`); audited 15 seeded `F1`–`F12` items (`seed=2026112905`: `13` VERIFIED, `2` PARTIAL — reopening **P9** on missing `F6.A2` 30s inactivity auto-forfeit).
  4. **Step 3 — HTTP Security, Cache Staleness/Isolation & Sandbox Script**: Added per-request CSP nonces + HSTS + `frame-ancestors 'none'` + `nosniff` + `Referrer-Policy` + `Permissions-Policy` across API (`app.ts`), Guest (`middleware.ts`), and Console (`vite.config.ts`, `console.nginx.conf`, `console.Dockerfile`); fixed Fastify `setErrorHandler` so `413`/`4xx` content errors don't return `500`; verified brute-force `429 + Retry-After`, JWT `alg:none`/expired/refresh-reuse revocation, SQLi/RTL/NUL/XSS escaping, `<= 3s` cache invalidation + two-venue cache isolation in API + Playwright; created `scripts/payments-sandbox-check.ts`.

---

## 2. PHASE LEDGER

| Phase | Status | §18 exit met? | Honest Session 05 Evidence (2026-11-30) |
|---|---|---|---|
| **P0 — Foundation** | **in_progress** | partial | Native PG17/Redis passes `build`, `typecheck`, `lint`, `test:coverage --force`, `rls.integration.test.ts` (`62/62` `public` tables classified), `ALLOW_DEGRADED_REDIS=false`; **remaining**: run host `C01`–`C05` on pinned Compose PG16/Redis7/MinIO/Mailpit (`docker compose -f infra/docker-compose.yml up -d`). |
| **P1 — Catalog & Admin basics** | **done** | **yes** | `catalog.integration.test.ts` (`3/3`: 45-item `< 120 KB gz`, 150-item **`9,095 gz B`** `<= 122,880 B`, ETag `304`, CRUD, 86 outbox WS), `http-security-and-cache.integration.test.ts` (`<= 1s` bust & 2-venue isolation), `catalog.test.ts` (`5/5`), `ui-flows.spec.ts` **VERIFIED**. |
| **P2 — Floor, Tables, QR, Sessions** | **done** | **yes** | `qr-sessions.integration.test.ts` (`3/3`: SVG sheet, tampered/rotated `403` + `audit_logs` `qr.tamper_detected` assertion, `20`-scan race, `T01 -> T02` `tf_guest` cookie rotation + `202` clear) and `ui-flows.spec.ts` (`T15 -> T16`) **VERIFIED**. |
| **P3 — Guest menu, cart, ordering** | **in_progress** | partial | `check-guest-bundle.mjs` enforces `<= 150,000 gz B` (**`117,467 gz B`**), CDP Slow 4G + 4x CPU **`lcpMs=412, inpMs=32, cls=0, jsTransferBytes=117,372 B`**, `multi-context.spec.ts`, `resilience-and-guards.integration.test.ts`; **remaining**: standalone Lighthouse CLI (`C06`) & `@next/bundle-analyzer` on networked host. |
| **P4 — Staff orders & table ops** | **done** | **yes** | `3` consecutive runs of `scripts/bench-confirm-kds.mjs` with `0005_outbox_partial_idx` (`30` KDS WS, `100` background guests): Run 1 `p95=234.86 ms` (`max=295.38`), Run 2 `p95=241.97 ms` (`max=419.36`), Run 3 `p95=227.08 ms` (`max=401.29`); `multi-context.spec.ts` (`p95=157 ms`) & `staff-orders.integration.test.ts` (`2/2`) **VERIFIED**. |
| **P5 — Kitchen Display System** | **done** | **yes** | `kds-60s-chaos.integration.test.ts` (`60,500 ms` real wall-clock drop + `/v1/sync` recovery), `outbox-resilience.integration.test.ts` (`pg_terminate_backend` `<= 5s`, 0 lost events), `KdsBoard.test.tsx`, `multi-context.spec.ts` **VERIFIED**. |
| **P6 — Call waiter & live floor map** | **done** | **yes** | `service-requests.integration.test.ts` (`3/3`, including `20`-sample sequential `service_request.created` WS delivery `< 1 s p95`, coalescing, `30s` cooldown, SLA escalation, `section_ids` authZ) & `multi-context.spec.ts` (`192 ms`) **VERIFIED**. |
| **P7 — Billing, split, tip, payments** | **in_progress** | partial | `packages/payments` at `100% L / 92.12% B` with fixed `payment_id`/`bill_id`/`venue_id` metadata + webhook/error branches, `bill.test.ts` (`10,000` fuzz + `100%` B), `billing.integration.test.ts` (`4/4`); **remaining**: `C14` live Stripe + Razorpay sandbox keys/SDKs (`scripts/payments-sandbox-check.ts`). |
| **P8 — Receipts & reviews** | **done** | **yes** | `packages/email/src/receipt.test.ts` (`3/3`), `receipts-reviews.integration.test.ts` (`1/1`), `http-security-and-cache.integration.test.ts` (`renderReceiptEmail` + `%PDF-1.4` stored-XSS escape verified) **VERIFIED** (live Resend key tracked in §8). |
| **P9 — Wi-Fi, Rewards, Games** | **in_progress** (reopened) | partial | `packages/games` (`5/5`), `engagement.integration.test.ts` (`2/2`: Wi-Fi gate, `/v1/sync` reconnect, reward bill discount & IDOR/participant guards), idempotent loyalty ledger; **reopened (`F6.A2` spot-audit gap)**: automatic **30 s player-disconnect forfeit timer** is not implemented (`game_rooms` remain open indefinitely). |
| **P10 — Admin completeness, reports, hardening** | **in_progress** | partial | `112×10` OpenAPI authz matrix (`1,120` live cells), `62`-table RLS audit, enforced coverage floors (`payments 92.12% B`, `console 76.58% B`, `guest 84.45% L / 80.33% B`, `api 95.62% L / 87.61% B`, `shared 99.8% L / 97.36% B`), CSP nonces/headers/`413` fix, SSR cache staleness, `security-and-cache.spec.ts`; **remaining**: host `C06`–`C12` (`k6`, `gitleaks`, `pnpm audit`, `semgrep`, `trivy`, `zap`, Lighthouse, multi-browser Firefox/WebKit). |
| **P11 — Launch readiness** | **in_progress** | partial | [host-verify.sh](scripts/host-verify.sh) (`C01`–`C16`), `backup-restore-drill.sh`, `.env.production.example`, runbooks; **remaining**: host `C14`–`C16` (live sandbox payments, Compose backup/restore, `docker-compose.prod.yml` boot with placeholder env + physical screen-reader QA). |

---

## 3. HOST KIT (`scripts/host-verify.sh`)

Run the packaged host verification suite on a networked Debian/Kali machine with Docker Engine, `sudo`, Playwright deps, and `.env` test keys:

```bash
# List all 16 checks and status codes
./scripts/host-verify.sh --list

# Run the default full verification suite (~5–15 min)
./scripts/host-verify.sh

# Run a single check (examples: Compose from zero, Lighthouse, Payments sandbox)
./scripts/host-verify.sh --only C01
./scripts/host-verify.sh --only C06
./scripts/host-verify.sh --only C14

# Run the 2-hour endurance k6 soak alongside C07 (~2.5 h total)
SOAK=1 ./scripts/host-verify.sh

# Tear down Compose/volumes cleanly
./scripts/host-verify.sh --clean
```

- **Check IDs (`C01`–`C16`)**:
  - `C01` Compose up from zero on pinned PG16/Redis7/MinIO/Mailpit (`down -v && up -d` + health wait)
  - `C02` Zero-state `db:migrate` + `seed`
  - `C03` Full `build`, `typecheck`, `lint`, `test:coverage --force`, `@tableflow/db test:integration` (`ALLOW_DEGRADED_REDIS=false`)
  - `C04` Two API instances (`4001`, `4002`) + Socket.IO Redis adapter cross-instance event delivery (`scripts/lib/two-instance-ws-check.mjs`)
  - `C05` Playwright E2E across Chromium, WebKit, and Firefox (`PW_ALL_BROWSERS=1`)
  - `C06` Lighthouse mobile Simulated Slow 4G on `/t/T01` asserted `LCP <= 2.0s`, `CLS <= 0.05`, `TBT <= 300ms`
  - `C07` `k6` smoke (`infra/k6/smoke.js`) + write-path ramp (`tests/load/k6-dining-flow.js`, auto-fetching live `K6_QR_SIG`; `10m` default / `2h` with `SOAK=1`)
  - `C08` `gitleaks` full git-history secret scan
  - `C09` `pnpm audit --prod` (fails on High/Critical advisories)
  - `C10` `semgrep` (`auto`, `p/owasp-top-ten`, `p/typescript`)
  - `C11` `trivy` filesystem + built `api`, `guest`, `console`, `worker` Docker image scans
  - `C12` OWASP ZAP baseline scan on Guest & API
  - `C13` `curl` security-header & `Set-Cookie` attribute assertions across API, Guest, Console
  - `C14` Live Stripe + Razorpay sandbox check (`scripts/payments-sandbox-check.ts`; uses `stripe listen --forward-to http://127.0.0.1:4000/v1/webhooks/stripe`)
  - `C15` `scripts/backup-restore-drill.sh` on Compose Postgres
  - `C16` `infra/prod/docker-compose.prod.yml` config validation + stack boot with `.env.production.example`
- **Status rules**: Every check exits `PASS`, `FAIL`, `SKIPPED_TOOL_MISSING`, or `SKIPPED_NO_KEYS`. Any `FAIL` exits non-zero; `SKIPPED_*` is recorded as `UNVERIFIED` (never `PASS`).
- **Preflight**: Detects Debian/Kali tools and prints `apt` / `pipx` / release-tarball instructions (`never` calls `sudo` automatically).
- **Artifacts to return after host run**: Compress/share the generated `docs/verification/host-run/<UTC-timestamp>/` directory (`summary.md`, `summary.json`, and `C01.log`..`C16.log`).

---

## 4. NEXT ACTION
1. On a networked Kali/Debian host, follow **§3 HOST KIT** (`./scripts/host-verify.sh`), install any missing CLIs reported by preflight (including `pnpm --filter @tableflow/payments add stripe razorpay` & `.env` sandbox keys before `C14`), and deliver **`docs/verification/host-run/<UTC-timestamp>/`** (`summary.md`, `summary.json`, `C*.log`) for final P0/P3/P7/P10/P11 closure or triage.
2. In parallel/next engineering pass, implement & test the `30 s` player-disconnect auto-forfeit timer in `apps/api/src/routes/engagement.ts` + `packages/games` to close reopened **P9** (`F6.A2`), plus `@tableflow/worker` unit tests with live sandbox email if desired.

---

## 5. DECISIONS (ADR-lite)
| ID | Date | Decision | Why | Alternatives rejected |
|---|---|---|---|---|
| D1 | 2026-11-28 | Enforce PostgreSQL RLS with `FORCE ROW LEVEL SECURITY` + non-superuser `tableflow_app` role and `set_config('app.tenant_id', ..., true)` inside transactions | Superusers/owners bypass normal RLS; `is_local=true` prevents pool leakage | App-only `WHERE tenant_id = ?` |
| D2 | 2026-11-28 | Symlink `mind.md -> Mind.md` at repo root | Single source of truth for `Mind.md` / `mind.md` references | Duplicate files |
| D3 | 2026-11-28 | Use `jose` (HS256) + `@node-rs/argon2` (`m=65536, t=3, p=1`) + Node `crypto` AES-256-GCM/HMAC + RFC-6238 TOTP | Meets ASVS L2 & §12.2 parameters | `bcrypt`/`scrypt` |
| D4 | 2026-11-28 | Graceful Redis fallback (`ALLOW_DEGRADED_REDIS`) in `api`/`worker` while enforcing `false` in prod | REST continuity on transient Redis drop | Crash on transient drop |
| D5 | 2026-11-28 | Commit refresh-token reuse family revocation before throwing `AppError` outside `withSystemDb` | Prevents `ROLLBACK` from erasing token-family revocation | Throwing inside transaction callback |
| D6 | 2026-11-29 | Keep `scripts/with-local-stack.sh` (PG 17.12 / Redis 7.4.2) for offline CI/verification while strictly forbidding it as P0 Docker proof | Enables full real-DB/Redis verification offline while keeping P0 honest | Mocking DB/Redis |
| D7–D18 | 2026-11-29 | Schedule `Intl` DST rules; lock `FOR UPDATE OF v`; awaited Redis adapter clients; `tf_guest` cookie rotation + Bearer precedence (`D10`); React WS primitive deps; `LISTEN/NOTIFY` outbox; `3s` Redis menu cache; game room WS; fresh-evidence rule; `UNLISTEN` shutdown drain; waiter `section_ids` authZ; `@tableflow/shared/client` + SSR pre-fetch + `150 KB gz` bundle gate | Recorded in Session 01–04 ledger | — |
| D19 | 2026-11-29 | Add PG partial index `0005_outbox_partial_idx` (`WHERE published_at IS NULL`), `LIMIT 500` batch drain, pooled `DATABASE_URL` warning, & reconnect backoff + re-`LISTEN` | Cuts 300-sample Confirm->KDS `p95` from `518 ms` tail down to `227–242 ms` (`max <= 419 ms`) even with `150k+` published rows and survives `pg_terminate_backend` in `<= 5s` | Increasing DB pool size in benchmark only |
| D20 | 2026-11-29 | Treat all `62` `pg_catalog` public tables as allow-by-exception (`rls.integration.test.ts`), enforce `112×10` OpenAPI authz matrix (`authz-matrix.integration.test.ts`), and emit CSP nonces + HSTS + `Permissions-Policy` + Fastify `413`/`4xx` `ProblemDetails` across API/Guest/Console | Prevents silent schema/route regressions (caught 2 real authz leaks and Fastify `500` on `>100 KB` body) | Ad-hoc manual spot checks |
| D21 | 2026-11-30 | Reopen **P9** (`F6.A2` spot-audit gap) until automatic `30 s` player-disconnect game forfeit exists | Adversarial spot audit (`seed=2026112905`) showed `/v1/sync` reconnect works but forfeit timer is absent | Treating reconnect-only as full `F6.A2` pass |

---

## 6. ASSUMPTIONS & KNOWN ISSUES / TECH DEBT
- **A1–A3**: Offline Debian `6.12.63+deb13-amd64` non-root sandbox (Node `v22.23.5`, pnpm `9.15.4`, PG `17.12`, Redis `7.4.2`, Chromium + WebKit); Docker daemon, `sudo`, npm registry, Firefox (`ENOSYS`), and vendor sandbox keys unavailable here (`host-verify.sh` handles them on Kali host).
- **Known issues**:
  - `I1` (Medium): Docker Engine unavailable in sandbox (`C01`–`C05`, `C11`–`C12`, `C15`–`C16` deferred to host run).
  - `I2` (Medium): `stripe` & `razorpay` SDKs and sandbox `.env` keys absent offline (`C14` / `scripts/payments-sandbox-check.ts` deferred to host run).
  - `I3` (Medium): `F6.A2` cross-table game `30 s` disconnect auto-forfeit timer unimplemented (`P9` reopened).
  - `I4` (Low): `k6`, `lighthouse`, `gitleaks`, `semgrep`, `trivy`, `zaproxy`, `shellcheck`, `@next/bundle-analyzer`, Firefox blocked offline (`host-verify.sh` preflight lists exact installs).

---

## 7. HUMAN ACTIONS NEEDED
- [ ] Run **`./scripts/host-verify.sh`** (plus `SOAK=1` for 2h k6 soak) on networked Kali host with Docker Engine & Composer v2 installed (`sudo` if needed per preflight hints), and install missing host tools (`k6`, `lighthouse`, `gitleaks`, `semgrep`, `trivy`, `zaproxy`, `shellcheck`, `stripe` CLI, Firefox deps).
- [ ] Populate `.env` (never commit) with `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_WEBHOOK_SECRET=whsec_...`, `RAZORPAY_KEY_ID=rzp_test_...`, `RAZORPAY_KEY_SECRET=...`, `RAZORPAY_WEBHOOK_SECRET=...`, `RESEND_API_KEY=re_...`, install `pnpm --filter @tableflow/payments add stripe razorpay` + `pnpm --filter @tableflow/guest add -D @next/bundle-analyzer`, and execute `./scripts/host-verify.sh --only C14` (`stripe listen --forward-to http://127.0.0.1:4000/v1/webhooks/stripe`) + `./scripts/host-verify.sh --only C06`.
- [ ] Return the resulting `docs/verification/host-run/<UTC-timestamp>/` archive (`summary.md`, `summary.json`, `C01.log`..`C16.log`).

---

## 8. §22 FINAL DEFINITION OF DONE SIGN-OFF CHECKLIST
- [ ] **Money & Accounting**: `packages/payments` `92.12%` B (`>= 90%` enforced) with `payment_id`/`bill_id`/`venue_id` contracts + vendor-doc tests, `bill.ts` `100%` B + `10,000` fuzz cases, `billing.integration.test.ts` (`4/4`); **pending**: live `C14` host sandbox run (`P7`).
- [x] **Security**: `62/62` `pg_catalog` public tables classified (`58` RLS-forced, `4` allowlisted), `112×10` (`1,120`-cell) live OpenAPI authz matrix enforced, CSP nonces + HSTS + `Permissions-Policy` + `nosniff` + `frame-ancestors 'none'` on API/Guest/Console, Fastify `413` fix, brute-force `429 + Retry-After`, JWT/refresh-reuse revocation, stored-XSS escape in API receipt HTML/PDF & Playwright Console/KDS, `<= 3s` cache invalidation + two-venue cache isolation verified.
- [ ] **Reliability & Ops**: `0005_outbox_partial_idx` + `pg_terminate_backend` `<= 5s` recovery (`outbox-resilience`), `3×300` Confirm->KDS (`p95=227.08–241.97 ms`), `60.5s` real KDS drop recovery, `host-verify.sh` harness tested offline; **pending**: Compose `C01`–`C05`/`C15`–`C16`, `C07` k6 soak, **P9** `F6.A2` 30s auto-forfeit timer.
- [ ] **Quality & Accessibility**: Full offline `build` / `typecheck` / `lint` / `test:coverage --force` (`shared 97.36% B`, `api 87.61% B`, `payments 92.12% B`, `console 76.58% B`, `guest 80.33% B`), `117,467 gz B <= 150,000 gz B` bundle gate, `8` Playwright Chromium specs (`50.0s`, `LCP=412 ms`, `INP=32 ms`, `CLS=0`, `0` axe violations); **pending**: standalone Lighthouse `C06`, Firefox/WebKit `C05`, `C08`–`C12` scans, physical SR QA.
- [x] **Verification Docs**: [env-proof.md](docs/verification/env-proof.md), [gap-report.md](docs/verification/gap-report.md), [p0-docker-proof.md](docs/verification/p0-docker-proof.md), [perf-honest.md](docs/verification/perf-honest.md), [rls-classification.md](docs/verification/rls-classification.md), [authz-matrix.md](docs/verification/authz-matrix.md), [spot-audit.md](docs/verification/spot-audit.md).

---

## 9. TEST & PERF EVIDENCE (Session 05 Post-Final-Edit Run — 2026-11-30 07:12 IST)
- Full chain inside `./scripts/with-local-stack.sh` (`ALLOW_DEGRADED_REDIS=false`, PG 17.12, Redis 7.4.2) exited **`0`**:
  - `pnpm build` (includes `check-guest-bundle.mjs`: **`408,048 raw B / 117,467 gz B <= 150,000 gz B`**) — exit `0`.
  - `pnpm typecheck` & `pnpm lint` (12 packages) — exit `0`.
  - `pnpm test:coverage --force` (`16/16` tasks exit `0`):
    - `@tableflow/ui`: `1` file / `3` tests — `100%` L / `100%` B / `100%` F
    - `@tableflow/shared`: `12` files / `45` tests — `99.8%` L / `97.36%` B / `100%` F (`>= 95%` enforced)
    - `@tableflow/db` (unit): `1` file / `5` tests — `98.93%` L / `84.21%` B / `85.71%` F; (`test:integration`): `4/4` tests (`62` `public` tables classified)
    - `@tableflow/email`: `2` files / `6` tests — `93.22%` L / `92.55%` B / `94.11%` F
    - `@tableflow/games`: `2` files / `5` tests — `87.43%` L / `80.92%` B / `84%` F
    - `@tableflow/payments`: `1` file / `5` tests — `100%` L / **`92.12%` B** / `100%` F (`>= 90%` B enforced)
    - `@tableflow/console`: `3` files / `13` tests — `90.28%` L / **`76.58%` B** / `79.25%` F (`>= 75%` B enforced)
    - `@tableflow/worker`: `2` files / `5` tests — `88.49%` L / `87.71%` B / `85.71%` F
    - `@tableflow/guest`: `8` files / `13` tests — **`84.45%` L / `80.33%` B** / `81.11%` F (`>= 80%` L & B enforced)
    - `@tableflow/api`: `22` files / `61` tests — **`95.62%` L / `87.61%` B** / `97.93%` F (`>= 85%` L & B enforced)
  - `pnpm test:e2e`: **`8 passed (50.0s)`** on Chromium (`GUEST_THROTTLED_PERF_METRICS`: `lcpMs=412, inpMs=32, cls=0, jsTransferBytes=117372`, `CONFIRM_TO_KDS_LATENCY_MS p50=134 p95=157`, `CALL_WAITER_PULSE_LATENCY_MS=192`, `security-and-cache.spec.ts` passed).
  - `bash scripts/test-host-verify.sh`: **`HOST_VERIFY_HARNESS_OK pass=5 fail=1 skipped_no_keys=1 skipped_tool_missing=6`**.
- `3×` consecutive `node scripts/bench-confirm-kds.mjs` with `0005_outbox_partial_idx` (`30` KDS WS clients + `100` concurrent background guest cart clients):
  - Run 1: `n=300, p50=176.56 ms, p95=234.86 ms, p99=269.48 ms, max=295.38 ms` (`31,479` bg ops)
  - Run 2: `n=300, p50=185.05 ms, p95=241.97 ms, p99=282.62 ms, max=419.36 ms` (`31,817` bg ops)
  - Run 3: `n=300, p50=174.16 ms, p95=227.08 ms, p99=257.50 ms, max=401.29 ms` (`31,239` bg ops)
  - Idle DB xacts: `legacy_50ms_qps=13.33 -> listen_notify_1s_qps=1.33`.
