# Mind.md — TableFlow live state
_Last updated: 2026-11-30T17:55:00+05:30 · Agent/session: Adversarial-Verifier-06 · Scope: F6.A2 Forfeit, Traceability & §8/§11/§19 Full-Stack Closures_

## 0. TL;DR
- **Session 06 offline (`ALLOW_DEGRADED_REDIS=false`, PG 17.12, Redis 7.4.2):** closed **P9 (`F6.A2`)** via Redis presence + PG deadline (`0006`) + advisory-locked sweeper (`31.8s` 2-inst forfeit, `29s` reconnect, restart, sweeper race, anti-farming, Guest countdown UI); closed **11 §8/§11/§19 gaps** (`0007_step2_gaps`: sequential receipts, walk-out + report, merge bill, EOD variance, GDPR export/erase + 24m worker retention, CSV import, course hold/fire, multi-page QR PDF, `PrinterAdapter`, daily email, staff Web Push); enforced [traceability.csv](docs/verification/traceability.csv) in `pnpm build` (**`91` criteria: `80` VERIFIED, `10` PARTIAL, `1` MISSING**).
- **Phase status:** **P1, P2, P4, P5, P6, P8, P9 are `done` (VERIFIED)**; **P0, P3, P7, P10, P11 are `in_progress`** pending networked Kali host verification (`C01`–`C16`).
- **NEXT ACTION:** Human runs `./scripts/host-verify.sh` (`~20–35 min` default, `~2.5 h` with `SOAK=1`) on a networked Kali host and returns `docs/verification/host-run/<UTC-timestamp>/`.

---

## 1. PHASE LEDGER (Traceability: [traceability.csv](docs/verification/traceability.csv))
| Phase | Status | Evidence & Remaining Host Work |
|---|---|---|
| **P0** Foundation | **in_progress** | Offline PG17/Redis7 `ALLOW_DEGRADED_REDIS=false` green (`65` PG tables: `61` RLS-forced + `4` allowlisted); **remaining:** Compose `C01`–`C05` & CI (`P0.E1`, `P0.E5`). See [p0-docker-proof.md](docs/verification/p0-docker-proof.md). |
| **P1** Catalog | **done** | `45`-item + `150`-item (`<=120 KB gz`), `86` outbox WS, `<=1s` bust & CSV import/export (`F11.M2` image AVIF/WebP derivatives note in traceability). |
| **P2** Floor & QR | **done** | Tamper `403` + `audit_logs`, `20`-scan race, `tf_guest` cookie rotation, multi-page HTML/SVG + `%PDF-1.4` QR sheets. |
| **P3** Guest Menu/Cart | **in_progress** | `117,638 gz B <= 150 KB`, CDP Slow 4G `lcpMs=420, inpMs=40, cls=0`; **remaining:** Lighthouse CLI `C06` (`F2.A1`, `P3.E3`). See [perf-honest.md](docs/verification/perf-honest.md). |
| **P4** Staff Orders | **done** | `3×300` Confirm->KDS `p95=227–242 ms`, `E2E p95=213 ms`, course `holdCourses` + `courses/fire`, merge shared bill, walk-out `ABANDONED`, `PrinterAdapter`. |
| **P5** KDS | **done** | `60.5s` real WS drop recovery (`kds-60s-chaos`), `pg_terminate_backend` `<=5s` recovery (`outbox-resilience`), `0005_outbox_partial_idx`. |
| **P6** Floor & Waiter | **done** | `20x` floor pulse `<1s`, coalescing, `section_ids` authZ, `push_subscriptions` + Web Push dispatch on waiter calls. |
| **P7** Billing & Pay | **in_progress** | `payments 92.12% B`, `bill.test.ts` `10k` fuzz (`100% B`), cashier EOD cash variance + walkout loss; **remaining:** `C14` live Stripe/Razorpay sandbox keys (`P7.E1`). |
| **P8** Receipts & Reviews | **done** | Sequential `RCP-YYYY-000001` (`receipt_sequences`), EN/HI PDF + XSS-escaped HTML, worker retries, non-gated Google link, `<=3★` alert. |
| **P9** Wi-Fi, Rewards, Games | **done** | Closed `F6.A2`: `forfeit.ts` (`8/8`), `game-forfeit.integration.test.ts` (`31.8s` 2-inst forfeit, `29s` reconnect, restart, sweeper race, anti-farming), `EngageSheet.test.tsx`. |
| **P10** Reports & Hardening | **in_progress** | `122×10` (`1,220`-cell) OpenAPI authz, `65`-table RLS, CSP nonces/HSTS/XSS/413, GDPR export/erase + 24m worker `expiry`, worker `reports` email; **remaining:** `C07`–`C12` scans (`P10.E1`, `P10.E2`). |
| **P11** Launch | **in_progress** | Host kit `C01`–`C16` (`test-host-verify.sh`), backup/restore drill, runbooks; **remaining:** `C15`–`C16` staging + live sandbox payment rehearsal (`P11.E1`, `P11.E2`). |

Detail history for Sessions 01–05 & `3×300` benchmark logs live in [ledger-history.md](docs/verification/ledger-history.md) and [spot-audit.md](docs/verification/spot-audit.md).

---

## 2. HOST VERIFICATION KIT (`scripts/host-verify.sh`)
Run on a networked Debian/Kali host (Docker Engine, `sudo`, Playwright deps, `.env` keys; preflight prints install hints, never runs `sudo`):
- `./scripts/host-verify.sh --list` — list checks `C01`–`C16` (details in [ledger-history.md](docs/verification/ledger-history.md))
- `./scripts/host-verify.sh` — full suite (**`~20–35 min` default**; `C07` alone is `10 min` k6 ramp + Compose/build/test/E2E/scans)
- `SOAK=1 ./scripts/host-verify.sh` — includes 2h k6 endurance soak (**`~2.5 h` total**)
- `./scripts/host-verify.sh --only C01,C06,C14` · `--clean`
- Exits non-zero on any `FAIL`; `SKIPPED_TOOL_MISSING` / `SKIPPED_NO_KEYS` count as `UNVERIFIED`.
- **Return:** `docs/verification/host-run/<UTC-timestamp>/` (`summary.md`, `summary.json`, `C01.log`..`C16.log`).

---

## 3. DECISIONS (Full ADR Table: [0002-verification-decisions.md](docs/adrs/0002-verification-decisions.md))
- **D1–D6:** Non-bypass `tableflow_app` `FORCE RLS`; `mind.md` symlink; `jose`+`@node-rs/argon2`; `ALLOW_DEGRADED_REDIS` prod fail-closed; commit reuse revocation outside tx; offline stack not P0 proof.
- **D7–D18:** `Intl` DST schedules; `FOR UPDATE` QR locks; awaited Redis WS adapter; `tf_guest` cookie rotation; primitive WS deps; `LISTEN/NOTIFY` outbox; `3s` Redis menu cache; DB-checked WS room authZ; fresh-evidence rule; `UNLISTEN` drain; `section_ids` authZ; `@tableflow/shared/client` + SSR + `150 KB gz` gate.
- **D19–D21:** `0005_outbox_partial_idx` (`LIMIT 500`, `<=5s` `pg_terminate_backend` recovery); `rls` + `authz-matrix` + CSP/HSTS/`413` fix; Session 05 P9 reopen.
- **D22–D24 (Session 06):** Distributed `F6.A2` forfeit (Redis heartbeat + PG `disconnect_deadline_at` `0006` + PG advisory-locked sweeper); `0007_step2_gaps` (sequential receipts, walk-out, merge bill, EOD variance, GDPR export/erase + 24m worker retention, CSV import, courses, QR PDF, `PrinterAdapter`, daily email, Web Push); `pnpm build` runs `generate-traceability.mjs --check`.

---

## 4. KNOWN ISSUES & HUMAN ACTIONS NEEDED
- **Host-blocked offline (`A1`–`A3`):** No Docker daemon, `sudo`, npm registry, Firefox (`ENOSYS`), or live Stripe/Razorpay/Resend/VAPID keys inside sandbox.
- [ ] On networked Kali/Debian host: install missing CLIs per `./scripts/host-verify.sh` preflight (`docker.io`, `docker-compose-v2`, `k6`, `lighthouse`, `gitleaks`, `semgrep`, `trivy`, `zaproxy`, `shellcheck`, `stripe`, Firefox deps) and `pnpm --filter @tableflow/payments add stripe razorpay` + `pnpm --filter @tableflow/guest add -D @next/bundle-analyzer`.
- [ ] Populate `.env` (never commit) with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `VAPID_PUBLIC_KEY`.
- [ ] Execute `./scripts/host-verify.sh` (`~20–35 min`; optional `SOAK=1` `~2.5 h`) and share `docs/verification/host-run/<UTC-timestamp>/`.

---

## 5. SESSION 06 POST-FINAL-EDIT VERIFICATION (PG 17.12, Redis 7.4.2, `ALLOW_DEGRADED_REDIS=false`)
- `pnpm build` (`traceability:check` + guest bundle **`117,638 gz B <= 150,000 gz B`**), `pnpm typecheck`, `pnpm lint` — **exit `0`** (`91` criteria: `80` VERIFIED, `10` PARTIAL, `1` MISSING).
- `pnpm test:coverage --force`:
  - `ui` `1/3` (`100% L / 100% B`) · `shared` `12/45` (`99.8% L / 97.36% B`) · `email` `2/6` (`93.22% L / 92.55% B`) · `games` `3/8` (`88.75% L / 83.47% B`) · `db` unit `1/5` (`98.93% L / 84.21% B`) + `db` int `1/4` (`65/65` tables) · `payments` `1/5` (`100% L / 92.12% B`) · `console` `3/14` (`89.75% L / 76.48% B`) · `worker` `3/8` (`90.17% L / 92.92% B`) · `guest` `8/15` (`84.66% L / 80.75% B`) · `api` `24/66` (`94.56% L / 85.24% B`).
- `pnpm test:e2e`: **`8 passed (1.0m)`** Chromium (`lcpMs=420, inpMs=40, cls=0, jsTransferBytes=117544`; `Confirm->KDS p95=213 ms`; `WaiterPulse=246 ms`).
- `bash scripts/test-host-verify.sh`: **`HOST_VERIFY_HARNESS_OK pass=5 fail=1 skipped_no_keys=1 skipped_tool_missing=6`**.
