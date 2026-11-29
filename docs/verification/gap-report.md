# TableFlow gap report — adversarial re-verification (Steps 1–4)

Date: 2026-11-29
Scope: fresh evidence produced in this session only. Historical claims in commits or `Mind.md` are not treated as proof.

## Evidence command index

| ID | Command | Actual result |
|---|---|---|
| E1 | `sudo -n apt-get update && sudo -n apt-get install -y docker.io docker-compose-v2` | Exit `1`: `sudo: a password is required`; `sudo -n true` also reported `no new privileges`. Docker is not installed or runnable here. |
| E2 | `PLAYWRIGHT_BROWSERS_PATH=/home/elliot/startup/.playwright-browsers pnpm --filter @tableflow/e2e exec playwright install chromium firefox webkit` | Exit `1`: repeated `getaddrinfo EAI_AGAIN cdn.playwright.dev`. The preinstalled read-only cache contains Chromium `1255`, Firefox `1572`, and WebKit `2388`. |
| E3 | `./scripts/with-local-stack.sh … db:migrate … seed … vitest run redis-adapter.integration.test.ts` | Exit `0`: `3 migrations found`, `No pending migrations`, `Demo venue … 45 items`, and `3 passed (3)` in `437ms`. Native PostgreSQL `17.12`, Redis `7.4.2`, `ALLOW_DEGRADED_REDIS=false`. |
| E4 | `pnpm build && pnpm typecheck && pnpm lint && pnpm test:unit` | Exit `0`: build `10/10`; typecheck `17/17`; lint `17/17`; unit `16/16`. Shared: `45` tests; bill property test: `10,000` cases. |
| E5 | `pnpm test:coverage --force` on the native stack | Fresh artifacts: shared `99.8%` lines / `97.35%` branches; API `95.56%` / `85.88%`; `money.ts`, `bill.ts`, and every `state-machines/**` file `100%` branches. |
| E6 | `pnpm test:e2e` on the native stack | `6 passed (28.9s)`. Four-context scenario logged `CONFIRM_TO_KDS_LATENCY_MS samples=[162,184,135,129,140] p50=140 p95=184`; axe/RTL/Vitals passed. |
| E7 | `git ls-files --error-unmatch .env.production.example` | Exit `0`: `.env.production.example` is tracked. `git check-ignore` reports only `.env` ignored. |

## §18 phase ledger

Each row is exactly one status: **VERIFIED**, **CODE-ONLY**, **UNVERIFIED**, or **FAILING**. A phase remains reopened unless every exit condition is VERIFIED.

| Phase | §18 exit criterion / required acceptance evidence | Status | Evidence or gap |
|---|---|---|---|
| P0 | `pnpm install && pnpm build && pnpm test` green; `/readyz`, login, RLS test, CI green | UNVERIFIED | E3 proves strict `/readyz`/login behavior inside the adapter test and E4 proves build/unit; no exact root `pnpm test`, fresh RLS integration, GitHub CI, or Docker Compose. |
| P1 | Admin can build menu; public menu `<120 KB gz`; DST schedule tests; 86 event | CODE-ONLY | E3 seeded 45 items and E6 includes an 86-sync spec, but payload size and DST schedule were not freshly measured. |
| P2 | Scan/session; tampered QR `403`; 20 concurrent scans produce one session; printable QR sheet | CODE-ONLY | E6 exercised live floor/QR operations, but no fresh tamper, 20-scan, or print-sheet output was produced. |
| P3 | Two-phone shared-cart Playwright; idempotency + price-tamper; Lighthouse budgets | UNVERIFIED | E6 verifies shared-cart/order; no fresh price-tamper/idempotency output and standalone Lighthouse is blocked by E2. |
| P4 | Confirm→fire `<500 ms` p95; double-confirm race; reject notification | UNVERIFIED | E6 verifies confirm→KDS p95 `184 ms` and rejection UI, but not the distinct double-confirm race. |
| P5 | 60s drop chaos; threshold tests; guest→kitchen→Ready | UNVERIFIED | E6 verifies guest→KDS→Served; 60s loss and threshold tests have no fresh command output. |
| P6 | Tap→pulse `<1 s` p95; duplicate suppression; section authorization | UNVERIFIED | E6 verifies tap→floor pulse→acknowledge UI; it did not report latency percentile, duplicate suppression, or section authorization. |
| P7 | F8 sandbox tests; webhook replay/out-of-order; 10k Σ property | UNVERIFIED | E4 verifies `10,000` bill property cases; E6 verifies split/tips, failed-payment retry, stale-409 recovery, zero balance. Replay/out-of-order, reconciliation, and F8 sandbox matrix lack fresh evidence. |
| P8 | EN/HI snapshots; resend; review never gates Google link | CODE-ONLY | E6 verifies receipt queued after paid-session close; no localized snapshot/resend/review evidence. |
| P9 | deterministic engines; reconnect-resync; idempotent grants; redemption to bill | CODE-ONLY | E4 runs game unit tests and E6 two-browser game sync; no fresh reconnect, grant idempotency, or redemption proof. |
| P10 | §14 NFR evidence; zero high/critical findings; WCAG AA axe clean | UNVERIFIED | E5 verifies coverage; E6 gives Chromium axe `0` violations and RTL/Vitals, but no current k6/soak, security scan, Lighthouse, or complete NFR evidence. |
| P11 | staging full journey with real sandbox payments; complete §22 sign-off | UNVERIFIED | E7 verifies tracked production example; E1 prevents Compose/staging rehearsal and no real provider credential is available. |

## Required adversarial checks

| Required check | Status | Evidence / precise gap |
|---|---|---|
| Shared `>=95%` lines/branches; API `>=85%` lines/branches; money/state machines `100%` branches | VERIFIED | E5 and checked `vitest.config.ts`: shared `99.8/97.35`, API `95.56/85.88`, protected files `100%`. |
| Bill/split property tests at 10k cases | VERIFIED | E4: `bill.test.ts` passed `10,000 golden fuzz inputs`. |
| Four-context Playwright §2.2 scenarios (a)–(f) | VERIFIED | E6: `6 passed (28.9s)`; scenario logs p95 `184 ms`. |
| KDS 60s network-loss; Redis-down; DB-pause | UNVERIFIED | Tests exist but were not independently executed with named output this session. |
| Idempotency, price tamper, double confirm, concurrent claim, 20 parallel scans | UNVERIFIED | Implementations/tests exist, but no fresh dedicated race/guard output. |
| Webhook replay/duplicate/out-of-order and reconciliation | UNVERIFIED | No current execution evidence. |
| Generated RLS isolation across every tenant-scoped table | UNVERIFIED | No fresh `@tableflow/db test:integration` output. |
| axe-core on key screens; RTL smoke; Lighthouse guest route | UNVERIFIED | E6 verifies axe across Guest/Console and RTL; Lighthouse install is blocked by E2. |
| Docker Compose stack, migrations, and seed | FAILING | E1 blocks Docker; native E3 is real PG/Redis evidence but does not satisfy the Compose command. |

## Reopened phase ledger

All P0–P11 are reopened in `Mind.md`. The next verifier must first obtain a host that can run Docker Compose, then run dedicated named commands for outstanding race, chaos, RLS, webhook/reconciliation, Lighthouse, security, and staging criteria.
