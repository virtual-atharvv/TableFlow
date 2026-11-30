# TableFlow Host Verification Summary

- Generated (UTC): `2026-11-30T19:26:07.287Z`
- Host OS: `Debian GNU/Linux 13 (trixie)`
- Mode: `Standard (10m k6)`
- Policy: `SKIPPED_TOOL_MISSING` and `SKIPPED_NO_KEYS` count as **UNVERIFIED**, never `PASS`.

## Totals: `PASS=11` · `FAIL=0` · `UNVERIFIED(SKIPPED)=5` (tool=4, keys=1)

| ID | Check | Status | Duration (s) | Evidence |
|---|---|---|---:|---|
| C01 | Docker Compose up from zero on pinned images + health wait | **PASS** | 4 | [C01.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C01.log) |
| C02 | Database migrate from zero + seed on compose Postgres | **PASS** | 3 | [C02.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C02.log) |
| C03 | Build, typecheck, lint, test, coverage, and DB integration (ALLOW_DEGRADED_REDIS=false) | **PASS** | 403 | [C03.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C03.log) |
| C04 | Two API instances + Socket.IO Redis adapter cross-instance delivery | **PASS** | 2 | [C04.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C04.log) |
| C05 | Playwright E2E across chromium, webkit, and firefox | **PASS** | 148 | [C05.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C05.log) |
| C06 | Lighthouse mobile Simulated Slow 4G audit (LCP<=2.0s, CLS<=0.05, TBT<=300ms) | **SKIPPED_TOOL_MISSING** | 0 | [C06.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C06.log) |
| C07 | k6 smoke + write-path ramp (10m default, 2h with SOAK=1) with live K6_QR_SIG | **PASS** | 618 | [C07.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C07.log) |
| C08 | Gitleaks secret scan over full git history | **SKIPPED_TOOL_MISSING** | 0 | [C08.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C08.log) |
| C09 | pnpm audit --prod (fail on high/critical) | **PASS** | 2 | [C09.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C09.log) |
| C10 | Semgrep scan (auto, p/owasp-top-ten, p/typescript) | **PASS** | 23 | [C10.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C10.log) |
| C11 | Trivy filesystem + built Dockerfile image vulnerability scans | **SKIPPED_TOOL_MISSING** | 0 | [C11.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C11.log) |
| C12 | OWASP ZAP baseline scan on Guest + API | **SKIPPED_TOOL_MISSING** | 0 | [C12.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C12.log) |
| C13 | HTTP security header & cookie flag assertions across Guest, Console, API | **PASS** | 4 | [C13.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C13.log) |
| C14 | Payments sandbox verification (Stripe + Razorpay live test-mode) | **SKIPPED_NO_KEYS** | 0 | [C14.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C14.log) |
| C15 | Backup & restore drill on compose Postgres (pg_dump + fresh scratch DB) | **PASS** | 1 | [C15.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C15.log) |
| C16 | Production compose config validation + boot check with placeholder env | **PASS** | 161 | [C16.log](/home/elliot/startup/docs/verification/host-run/20261130T190316Z/C16.log) |
