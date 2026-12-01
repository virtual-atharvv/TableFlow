# Mind.md — TableFlow live state
_Last updated: 2026-12-01T18:50:00+05:30 · Session: Final-Builder-08 · Scope: Deploy Artifacts, Official Payment SDKs, Feature-Matrix Audit (246 reqs), CI/Deploy Workflows, Prod Ops & Staging Runbook_

## 0. TL;DR
- **Session 08 Build State (`DEPLOY-READY CODE`, offline-compiled only):** Completed Railway/Cloudflare Pages deploy config, official `stripe@^23.2.0` + `razorpay@^2.9.8` SDK integration + full F8 billing UI, 246-requirement feature completeness audit (`BUILT=158, BUILT-UNTESTED=59, PARTIAL=29, MISSING=0`), hardened SHA-pinned CI + staging/prod `deploy.yml` + `scripts/post-deploy-smoke.sh`, and production ops (`bootstrap-owner`, `create-tenant`, `MAINTENANCE_MODE`, PII-scrubbed Sentry, R2 backups, Console SetupWizard, Guest `/privacy`, `docs/deploy/DEPLOY.md`).
- **Offline Rule Honesty (`IMPLEMENTED-UNVERIFIED`):** Zero live Docker/E2E/k6/Lighthouse/Playwright/sandbox payment runs were executed in Session 08; newly added runtime paths carry **`IMPLEMENTED-UNVERIFIED`** until GitHub CI and Staging rehearsal run.
- **Phase status:** **P1, P2, P4, P5, P6, P8, P9 `done` (VERIFIED in Session 07)**; **P0, P3, P7, P10, P11 `in_progress`** (`IMPLEMENTED-UNVERIFIED` additions require CI + live Staging rehearsal to close).
- **NEXT ACTION:** human follows [docs/deploy/DEPLOY.md](docs/deploy/DEPLOY.md) on **STAGING** first (trigger CI, deploy staging via GitHub Actions / Railway + Cloudflare Pages, run `ops:bootstrap-owner`, configure test-mode Stripe/Razorpay webhooks, complete one real test card/UPI payment + Setup Wizard rehearsal before promoting `v*` to production).

---

## 1. PHASE LEDGER ([traceability.csv](docs/verification/traceability.csv) & [feature-matrix.csv](docs/verification/feature-matrix.csv))
| Phase | Status | Evidence & Unverified Runtime Scope (`CI + Staging`) |
|---|---|---|
| **P0** Foundation | **in_progress** | Session 07 Compose `C01`–`C05` PASS; Session 08 `IMPLEMENTED-UNVERIFIED`: SHA-pinned `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `infra/railway/*.railway.json`, `DATABASE_URL_DIRECT`, `/readyz`, `post-deploy-smoke.sh`. **Needs:** remote CI green. |
| **P1** Catalog | **done** | Session 07 VERIFIED + Session 08 `IMPLEMENTED-UNVERIFIED` additions: Postgres `pg_trgm` typo tolerance, `sort`/`minPriceMinor`/`maxPriceMinor`, upcoming schedule label, 3-size AVIF/WebP image derivatives + `altText`. |
| **P2** Floor & QR | **done** | Session 07 VERIFIED + Session 08 `IMPLEMENTED-UNVERIFIED` additions: `<120s` closed-session guard, stale multi-device QR heuristic, `?template=table_tent` printable HTML, `SetupWizard`. |
| **P3** Guest Menu/Cart | **in_progress** | Session 07 `115,024 gz B <= 150 KB` & CDP LCP `412ms`; Session 08 `IMPLEMENTED-UNVERIFIED` allergen `hide`/`flag` + explicit confirm dialog, `21+` badge, sticky ETA chip, `/privacy`, `/sw.js`. **Needs:** CI `lighthouse` Slow 4G gate. |
| **P4** Staff Orders | **done** | Session 07 VERIFIED + Session 08 `IMPLEMENTED-UNVERIFIED` `auto_accept` value/category thresholds, `PATCH /v1/sessions/:id/note` table note, `POST /v1/sessions/:id/split`, exported `firePendingOrderItems`. |
| **P5** KDS | **done** | Session 07 VERIFIED + Session 08 `IMPLEMENTED-UNVERIFIED` red `tableNote` banner on `KdsBoard`. |
| **P6** Floor & Waiter | **done** | Session 07 VERIFIED (`20x` pulse `<1s`, section authZ, `push_subscriptions`). |
| **P7** Billing & Pay | **in_progress** | Session 08 `IMPLEMENTED-UNVERIFIED`: official `stripe` + `razorpay` SDKs, claim lock `300s`, server tip allocation/round-up, custom split min/dust, `bank_transfer` instructions/15m expiry, cash change, `disputed` alert & `reconcile` worker. **Needs:** real Staging Stripe + Razorpay webhook rehearsal (`P7.E1`). |
| **P8** Receipts & Reviews | **done** | Session 07 VERIFIED + Session 08 `IMPLEMENTED-UNVERIFIED` per-rate `taxBreakdown` in receipts & HTML emails. |
| **P9** Wi-Fi, Rewards, Games | **done** | Session 07 VERIFIED (distributed `F6.A2` forfeit, anti-farming, countdown UI). |
| **P10** Reports & Hardening | **in_progress** | Session 07 `C07` k6/`C09`/`C10`/`C13` PASS; Session 08 `IMPLEMENTED-UNVERIFIED` `checkPasswordNotPwned`, `tracing.ts` OTLP/W3C, PII-scrubbed `sentry.ts`, `MAINTENANCE_MODE`, CI Gitleaks/Semgrep/Trivy/ZAP. **Needs:** CI security scans + 2h soak (`SOAK=1`). |
| **P11** Launch | **in_progress** | Session 07 `C15`/`C16` PASS; Session 08 `IMPLEMENTED-UNVERIFIED` `DEPLOY.md`, `ops:bootstrap-owner`, `ops:create-tenant`, prod `seed-scenario` guard, `backup-db-r2.sh`/`restore-db-r2.sh`, `alertmanager.yml`. **Needs:** live Staging rehearsal + backup drill on R2. |

---

## 2. FEATURE MATRIX SUMMARY ([feature-matrix.csv](docs/verification/feature-matrix.csv))
- Enforced on every `pnpm build` via `scripts/generate-feature-matrix.mjs --check`.
- **Totals (`246` requirements across F1–F12, §12–§16, §19, §22):** `BUILT=158` · `BUILT-UNTESTED=59` · `PARTIAL=29` · **`MISSING=0`**.
- Remaining `PARTIAL=29` items reflect CI/staging/live-key/screen-reader manual passes intentionally unrun in offline builder sessions (`P0`, `P3`, `P7`, `P10`, `P11`, manual VoiceOver/TalkBack).

---

## 3. KEY SESSION 08 DECISIONS & ARTIFACTS
- **Deploy Topology:** `api`, `worker`, `guest` on Railway (`infra/railway/*.railway.json`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`, `ALLOW_DEGRADED_REDIS=false`); `console` SPA on Cloudflare Pages (`apps/console/public/{_headers,_redirects}`); media/backups on R2 (`scripts/{backup,restore}-db-r2.sh` + pure Node SigV4 `scripts/lib/r2-s3.mjs`).
- **Production Safety Guards:** `DATABASE_URL_DIRECT` & `PAYMENTS_LIVE_ACK=I_HAVE_RUN_A_TEST_PAYMENT` enforced at boot (`packages/shared/src/env.ts`); `seed.ts` & `seed-scenario.ts` refuse `NODE_ENV=production`; `MAINTENANCE_MODE=true` shields guest routes (`503` + `Retry-After: 120`) while keeping `/healthz`, `/readyz`, `/v1/webhooks/*`, and `/v1/admin/*` alive; `sentry.ts` strips emails, Bearer tokens, cookies, and `?k=`.
- **Previous Host Evidence:** Latest local host verification remains Session 07 (`docs/verification/host-run/20261130T190316Z/summary.md`: `PASS=11, FAIL=0, UNVERIFIED=5`); full Session 01–07 ledger in `docs/verification/ledger-history.md`.
