# Verification Ledger History (Sessions 01–05)

Detailed historical verification records preserved from `Mind.md` so `Mind.md` remains lean (`<= 8 KB`) with full audit traceability.

## Session 05 Summary (`allow-degraded=false`, PG 17.12, Redis 7.4.2)

- **Step 1 — Host Verification Kit (`scripts/host-verify.sh`, `scripts/lib/host_common.sh`, `scripts/lib/host_checks.sh`, `scripts/lib/two-instance-ws-check.mjs`, `scripts/test-host-verify.sh`)**:
  - Packages `C01`–`C16` for networked Debian/Kali execution with preflight install hints (never calls `sudo` automatically), `--list`, `--only <id>`, `--clean`, `SOAK=1`, and strict status semantics (`PASS | FAIL | SKIPPED_TOOL_MISSING | SKIPPED_NO_KEYS`; any `SKIPPED*` = `UNVERIFIED`).
  - Realistic total runtime: **~20–35 min default** (`C07` alone runs a 10 min default k6 ramp + Compose/migrations/build/test/E2E/scans), or **~2.5 h with `SOAK=1`** (2h k6 endurance soak).
- **Step 2 — Exhaustive RLS & OpenAPI AuthZ Matrix**:
  - Classified `62` public tables (`58` RLS-forced, `4` allowlisted) and enforced `112` routes × `10` actors (`1,120` live cells). Fixed cross-tenant `?venueId` leaks (`admin-catalog.ts`, `admin-floor.ts`) and cross-table game IDOR (`engagement.ts`). See [rls-classification.md](./rls-classification.md) and [authz-matrix.md](./authz-matrix.md).
- **Step 3 — HTTP Security, Cache Staleness & Sandbox Payments Script**:
  - Per-request CSP nonces, HSTS, `frame-ancestors 'none'`, `nosniff`, `Permissions-Policy` across API/Guest/Console; Fastify `413`/`4xx` `ProblemDetails` error handler fix; brute-force `429 + Retry-After`, JWT/refresh reuse revocation, stored XSS escaping, `<= 3s` cache invalidation + 2-venue cache isolation; created [payments-sandbox-check.ts](../../scripts/payments-sandbox-check.ts).
- **Step 4 — Outbox Partial Index, 3× Bench, Coverage Floors & Spot Audit**:
  - Added `0005_outbox_partial_idx`, `LIMIT 500` batch drain, pooled `DATABASE_URL` warning, `pg_terminate_backend` `<= 5s` reconnect proof ([outbox-resilience.integration.test.ts](../../apps/api/src/__tests__/outbox-resilience.integration.test.ts)); lowered guest bundle gate to `<= 150,000 gz B` (`117,467 gz B` measured).
  - Enforced coverage thresholds: `payments >= 90% B` (`92.12%`), `console >= 75% B` (`76.58%`), `guest >= 80% L & B` (`84.45% L / 80.33% B`), `api >= 85% L & B` (`95.62% L / 87.61% B`), `shared >= 95% L & B` (`99.8% L / 97.36% B`).
  - Spot audit ([spot-audit.md](./spot-audit.md), `seed=2026112905`): `13` VERIFIED, `2` PARTIAL -> reopened **P9** on missing `F6.A2` 30s auto-forfeit timer.

### Session 05 Benchmark Runs (`node scripts/bench-confirm-kds.mjs`, `30` KDS WS, `100` bg guests)
- Run 1: `n=300, p50=176.56 ms, p95=234.86 ms, p99=269.48 ms, max=295.38 ms` (`31,479` bg ops)
- Run 2: `n=300, p50=185.05 ms, p95=241.97 ms, p99=282.62 ms, max=419.36 ms` (`31,817` bg ops)
- Run 3: `n=300, p50=174.16 ms, p95=227.08 ms, p99=257.50 ms, max=401.29 ms` (`31,239` bg ops)
- Idle DB xacts: `legacy_50ms_qps=13.33 -> listen_notify_1s_qps=1.33`.

### Host Verification Check Matrix (`scripts/host-verify.sh` `C01`–`C16`)
| ID | Verification Check | Blocking Condition Offline |
|---|---|---|
| `C01` | Compose up from zero on pinned PG16/Redis7/MinIO/Mailpit (`down -v && up -d`) | No Docker daemon / `sudo` |
| `C02` | Zero-state `db:migrate` + `seed` on Compose PG | Compose (`C01`) |
| `C03` | Full `build`, `typecheck`, `lint`, `test:coverage --force`, `@tableflow/db test:integration` (`ALLOW_DEGRADED_REDIS=false`) | Compose (`C01`) |
| `C04` | Two API instances (`4001`, `4002`) cross-instance Socket.IO Redis adapter (`two-instance-ws-check.mjs`) | Compose (`C01`) |
| `C05` | Playwright E2E across Chromium, WebKit, and Firefox (`PW_ALL_BROWSERS=1`) | Firefox `ENOSYS` in sandbox |
| `C06` | Lighthouse mobile Simulated Slow 4G on `/t/T01` (`LCP<=2.0s`, `CLS<=0.05`, `TBT<=300ms`) | Networked npm/CLI |
| `C07` | `k6` smoke (`infra/k6/smoke.js`) + write-path ramp (`tests/load/k6-dining-flow.js`; `10m` default / `2h` `SOAK=1`) | Host endurance run |
| `C08` | `gitleaks` full git-history secret scan | Binary not installed offline |
| `C09` | `pnpm audit --prod` (fails on High/Critical advisories) | No npm registry offline |
| `C10` | `semgrep` (`auto`, `p/owasp-top-ten`, `p/typescript`) | Requires registry rules fetch |
| `C11` | `trivy` filesystem + Docker image scans | No Docker / `trivy` |
| `C12` | OWASP ZAP baseline scan on Guest + API | No Docker / `zaproxy` |
| `C13` | `curl` security header & `Set-Cookie` attribute assertions | Compose stack (`C01`) |
| `C14` | Live Stripe + Razorpay sandbox check (`scripts/payments-sandbox-check.ts`; `stripe listen`) | Live vendor test keys/SDKs |
| `C15` | `scripts/backup-restore-drill.sh` on Compose Postgres | Compose (`C01`) |
| `C16` | `infra/prod/docker-compose.prod.yml` config validation + stack boot | No Docker daemon |
