# Mind.md — TableFlow live state
_Last updated: 2026-12-01T00:56:00+05:30 · Agent/session: Adversarial-Verifier-07 · Scope: Live Host Verification (`C01`–`C16`), Zod v4 & Dependency Hardening, E2E/k6 Perf_

## 0. TL;DR
- **Live Host Verification (`20261130T190316Z`, Debian 13, Docker Compose + Redis, `ALLOW_DEGRADED_REDIS=false`):** **`PASS=11` · `FAIL=0` · `UNVERIFIED(SKIPPED)=5`** ([summary.md](docs/verification/host-run/20261130T190316Z/summary.md)):
  - **PASS (`C01`–`C05`, `C07`, `C09`, `C10`, `C13`, `C15`, `C16`):** Compose `C01`/`C02` from zero; `C03` 10-pkg build/lint/typecheck/tests/coverage/`db:integration` (`403s`); `C04` 2-instance Socket.IO Redis adapter; `C05` **`24/24`** E2E across Chromium/WebKit/Firefox (`Confirm->KDS p95=201/263/233 ms`); `C07` 10-min `k6` (`489,936 reqs @ 815.97/s`, `read p95=17.44ms`, `write p95=51.07ms`, `0.00%` fail); `C09` `pnpm audit --prod` (`0` high/crit); `C10` Semgrep (`564` rules/`362` files: `0` findings); `C13` security headers; `C15` PG backup/restore drill; `C16` 4-app Docker build & 8-container prod Compose boot (`161s`).
  - **UNVERIFIED (`SKIPPED=5`):** `C06` (`lighthouse` missing), `C08` (`gitleaks` missing), `C11` (`trivy` missing), `C12` (`zap-baseline.py` missing), `C14` (live Stripe/Razorpay test keys absent).
- **Phase status:** **P1, P2, P4, P5, P6, P8, P9 `done` (VERIFIED)**; **P0, P3, P7, P10, P11 `in_progress`** strictly for missing external tools/keys/remote CI (`C06`, `C08`, `C11`, `C12`, `C14`, `P0.E5`).
- **NEXT ACTION:** Install missing host tools (`lighthouse`, `gitleaks`, `trivy`, `zaproxy`, `stripe`) & populate Stripe/Razorpay test keys in `.env`, then run `./scripts/host-verify.sh --only C06,C08,C11,C12,C14` (plus optional `SOAK=1` 2h soak).

---

## 1. PHASE LEDGER (Traceability: [traceability.csv](docs/verification/traceability.csv))
| Phase | Status | Evidence & Remaining Host Work |
|---|---|---|
| **P0** Foundation | **in_progress** | Compose `C01`–`C05` **PASS** (`ALLOW_DEGRADED_REDIS=false`, `24/24` cross-browser E2E, `C04` 2-instance WS); **remaining:** remote GitHub Actions trigger (`P0.E5`, `.github/workflows/ci.yml` SHA-pinned). |
| **P1** Catalog | **done** | `45`-item + `150`-item (`<=120 KB gz`), `86` outbox WS, `<=1s` bust & CSV import/export (`AdminItemPatchSchema` Zod v4 `.partial()` overwrite bug fixed & 10/10 verified). |
| **P2** Floor & QR | **done** | Tamper `403` + `audit_logs`, `20`-scan race, `tf_guest` cookie rotation, multi-page HTML/SVG + `%PDF-1.4` QR sheets. |
| **P3** Guest Menu/Cart | **in_progress** | **`115,024 gz B <= 150 KB`**, CDP Slow 4G `lcpMs=412, inpMs=48, cls=0` (`C05` `24/24`); **remaining:** Lighthouse CLI `C06` (`F2.A1`, `P3.E3`). |
| **P4** Staff Orders | **done** | Confirm->KDS **`C05` `p95=201–263 ms`** (Chromium/WebKit/Firefox), course `holdCourses` + `courses/fire`, merge bill, walk-out `ABANDONED`, `PrinterAdapter`. |
| **P5** KDS | **done** | `60.5s` WS chaos recovery, `pg_terminate_backend` `<=5s` recovery, `0005_outbox_partial_idx`, Console same-tx `ev.ts` dedupe & single-query KDS modifiers. |
| **P6** Floor & Waiter | **done** | `20x` floor pulse `<1s`, coalescing, `section_ids` authZ, `push_subscriptions` + Web Push dispatch on waiter calls. |
| **P7** Billing & Pay | **in_progress** | `payments 92.12% B`, `bill.test.ts` `10k` fuzz (`100% B`), cashier EOD variance + walkout loss; **remaining:** `C14` live Stripe/Razorpay sandbox keys (`P7.E1`). |
| **P8** Receipts & Reviews | **done** | Sequential `RCP-YYYY-000001` (`receipt_sequences`), EN/HI PDF + shared `escapeHtml()` HTML, worker retries, non-gated Google link, `<=3★` alert. |
| **P9** Wi-Fi, Rewards, Games | **done** | Distributed `F6.A2` forfeit (`31.8s` 2-inst, `29s` reconnect, restart, sweeper race, anti-farming), `EngageSheet` countdown UI. |
| **P10** Reports & Hardening | **in_progress** | `C07` 10m k6 **PASS**, `C09` `pnpm audit --prod` (`0` high/crit), `C10` Semgrep (`0` findings), `C13` headers **PASS**; **remaining:** `C08` gitleaks, `C11` trivy, `C12` ZAP, `SOAK=1` (`2h`). |
| **P11** Launch | **in_progress** | `C15` PG backup/restore **PASS**, `C16` 4-app Docker build & 8-container prod Compose boot **PASS**; **remaining:** live sandbox payment rehearsal (`P11.E1`) & final sign-off. |

Detail history for Sessions 01–05 & `3×300` benchmarks live in [ledger-history.md](docs/verification/ledger-history.md) and [spot-audit.md](docs/verification/spot-audit.md).

---

## 2. HOST VERIFICATION KIT (`scripts/host-verify.sh`)
Run on Debian/Kali with Docker Engine, CLI tools, Playwright deps, `.env` keys (`--list`, `--only <ids>`, `--clean`, `SOAK=1`):
- `./scripts/host-verify.sh --clean` — latest verified run: [summary.md](docs/verification/host-run/20261130T190316Z/summary.md) (`PASS=11, FAIL=0, UNVERIFIED=5`).
- Exits non-zero on any `FAIL` (`set +e; (set -Eeuo pipefail; ...)` subshell guard); `SKIPPED_*` never counts as `PASS`.

---

## 3. DECISIONS (Full ADR Table: [0002-verification-decisions.md](docs/adrs/0002-verification-decisions.md))
- **D1–D21:** Non-bypass `tableflow_app` `FORCE RLS`; `mind.md` symlink; `jose`+`argon2`; `ALLOW_DEGRADED_REDIS` prod fail-closed; DST `Intl`; `FOR UPDATE` QR locks; awaited Redis WS adapter; `tf_guest` cookie rotation; `LISTEN/NOTIFY` outbox + `0005` partial index; `3s` Redis menu cache; `150 KB gz` gate; AuthZ matrix + CSP/HSTS/`413` fix.
- **D22–D24 (Session 06):** Distributed `F6.A2` forfeit (`0006` + advisory-locked sweeper); `0007_step2_gaps` (11 features); `generate-traceability.mjs --check` in `pnpm build`.
- **D25–D27 (Session 07 Host):** `cgr.dev/chainguard/minio`, non-root `node`/`nginx-unprivileged` images (`api.Dockerfile` + `packages/games`), `.dockerignore`; Zod v4 (`4.6.7`), `next 15.5.29`, `fastify 5.12.8`, `nodemailer 10.6.2` + explicit `AdminItemPatchSchema`/`AdminDealPatchSchema` without `.partial()` default injection + shared `escapeHtml()` + `authTagLength: 16` + SHA-pinned CI; `k6` `noCookiesReset: true`, loopback `trustProxy`, 1-query QR resolve + menu L1 coalescing, Console same-tx `ev.ts` dedupe & `host-verify.sh` strict `set -e` subshell.

---

## 4. KNOWN ISSUES & HUMAN ACTIONS NEEDED
- [ ] On networked Kali/Debian host, install remaining 5 CLIs (`lighthouse`, `gitleaks`, `trivy`, `zaproxy`, `stripe`) + `pnpm --filter @tableflow/payments add stripe razorpay` & `@next/bundle-analyzer`.
- [ ] Populate `.env` (never commit) with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `VAPID_PUBLIC_KEY`.
- [ ] Run `./scripts/host-verify.sh --only C06,C08,C11,C12,C14` (and optional `SOAK=1 ./scripts/host-verify.sh --only C07`) to close remaining `UNVERIFIED` checks.

---

## 5. SESSION 07 VERIFIED EVIDENCE (`20261130T190316Z`, Compose PG 16 / Redis 7, `ALLOW_DEGRADED_REDIS=false`)
- **`C03` (`403s`):** `build` (guest `388,408 raw / 115,024 gz B`), `typecheck`, `lint`, `test`, `test:coverage --force`, `db test:integration` — **exit `0`**:
  - `ui` `100% L / 100% B` · `shared` `99.81% L / 97.19% B` (`12/45`) · `email` `91.68% L / 91.57% B` · `games` `89.49% L / 84.71% B` · `db` unit `98.96% L / 80% B` + int `4/4` · `payments` `100% L / 92.12% B` · `console` `89.8% L / 76.86% B` (`3/14`) · `worker` `90.17% L / 92.92% B` · `guest` `84.73% L / 80.99% B` (`8/15`) · `api` `94.84% L / 85.76% B` (`24/67`).
- **`C05` (`148s`):** **`24 passed (2.5m)`** across Chromium (`lcpMs=412, inpMs=48, cls=0`, `Confirm->KDS p95=201 ms`), WebKit (`p95=263 ms`), Firefox (`p95=233 ms`).
- **`C07` (`618s`):** `k6` 10m ramp (`300 VUs`): `489,936 reqs` (`815.97/s`), `612,420 checks` `100%`, `0.00%` fail, `read p95=17.44ms`, `write p95=51.07ms`.
- **`C09`/`C10`/`C13`/`C15`/`C16`:** `pnpm audit --prod` (`0` high/crit), Semgrep (`564` rules/`362` files: `0` findings), headers PASS, PG backup/restore (`1s`), prod Docker build/boot (`161s`). `test-host-verify.sh`: `pass=5 fail=1 skipped_no_keys=1 skipped_tool_missing=6`.
