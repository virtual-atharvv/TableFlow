<div align="center">
  <a href="https://github.com/virtual-atharvv/TableFlow">
    <img src="docs/assets/tableflow-logo.svg" alt="TableFlow — Open-Source QR Dining, KDS, Live Floor &amp; Split-Billing Operating System" width="840" />
  </a>

  <p>
    <strong>Multi-tenant QR dining, real-time Kitchen Display System (KDS), live floor operations, split billing &amp; guest engagement platform.</strong>
  </p>

  <p>
    <a href="https://github.com/virtual-atharvv/TableFlow/actions/workflows/ci.yml">
      <img src="https://github.com/virtual-atharvv/TableFlow/actions/workflows/ci.yml/badge.svg" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20.20%20%7C%20CI%2022-339933?logo=nodedotjs&logoColor=white" alt="Node.js >= 20.20" />
    <img src="https://img.shields.io/badge/pnpm-9.15.4-F69220?logo=pnpm&logoColor=white" alt="pnpm 9.15.4" />
    <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5.7" />
    <img src="https://img.shields.io/badge/PostgreSQL-16%2F17%20FORCE%20RLS-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL FORCE RLS" />
    <img src="https://img.shields.io/badge/Redis-7%20Adapter%20%2B%20BullMQ-DC382D?logo=redis&logoColor=white" alt="Redis 7" />
    <img src="https://img.shields.io/badge/E2E-Playwright%204--Context-2EAD33?logo=playwright&logoColor=white" alt="Playwright 4-Context E2E" />
  </p>

  <p>
    <a href="#features">Features</a> &middot;
    <a href="#architecture">Architecture</a> &middot;
    <a href="#monorepo-structure">Packages</a> &middot;
    <a href="#quick-start">Quick Start</a> &middot;
    <a href="#verification--quality-gates">Verification</a> &middot;
    <a href="CONTRIBUTING.md">Contributing</a> &middot;
    <a href="docs/architecture.md">Docs</a>
  </p>
</div>

---

## Overview

**TableFlow** is an end-to-end restaurant operating system built as a strictly typed TypeScript monorepo. Diners scan a signed table QR code to browse localized menus (with schedule windows, allergens, and real-time 86 syncing), collaborate on a shared cart across phones, call waitstaff, split bills cleanly by item or equal share, tip, pay, and play synchronized table games — while servers, cashiers, and kitchen stations coordinate through a live WebSocket-backed console backed by PostgreSQL `FORCE ROW LEVEL SECURITY` and a transactional outbox.

---

## Features

| Area                                                                       | Capabilities                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Guest PWA (`apps/guest`)**                                               | Mobile-first Next.js 15 menu PWA (`/t/[tableCode]`), multi-phone live shared cart, item variants/modifiers, out-of-stock alternatives, waiter call with live server acknowledgement, localized EN/HI/AR (including RTL `dir="rtl"`), offline cart queue recovery, itemized receipt (`/r/[token]`) & TV leaderboard (`/tv/leaderboard`) |
| **Staff & Floor Ops (`apps/console`)**                                     | Live interactive SVG floor map with pulsing `needs_help` service requests, one-tap order confirm/fire with optimistic conflict locking, item reject with suggested alternatives, table transfer/merge, cashier desk adjustments & refunds, QR signing/rotation & A4 print sheets                                                       |
| **Kitchen Display (`apps/console`)**                                       | Multi-station ticket routing rules, hardware-enrolled device tokens, bump/ready/recall/serve transitions, `/v1/sync` disconnect catch-up recovery                                                                                                                                                                                      |
| **Billing & Payments (`packages/shared`, `packages/payments`)**            | Integer minor-unit (`paise`/`cents`) billing math, `By Item` claim locking, percentage tips, stale-version `409` optimistic concurrency protection, Stripe/Razorpay + mock checkout adapters, idempotent webhook dedupe & out-of-order handling                                                                                        |
| **Engagement & Email (`packages/games`, `packages/email`, `apps/worker`)** | Wi-Fi gating modes, loyalty ledger & bill discounts, real-time two-player table games, BullMQ async receipt dispatcher with EN/HI HTML + PDF attachments & exponential backoff                                                                                                                                                         |
| **Multi-Tenant Security & Ops (`packages/db`, `apps/api`)**                | `ENABLE` & `FORCE ROW LEVEL SECURITY` on every `tenant_id` table (`tableflow_app` non-superuser role), immutable `audit_logs` / `order_events` / `loyalty_ledger` triggers, Argon2id + HS256 JWT rotation with reuse revocation, Prometheus `/metrics` & OpenAPI 3.1 spec                                                              |

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Browser & Device Clients"]
    G["Guest PWA\nNext.js 15 (:3000)"]
    C["Staff / KDS / Admin Console\nVite + React 19 (:5173)"]
  end

  subgraph Backend["API & Async Workers"]
    A["Fastify 5 REST API (/v1)\nSocket.IO Gateway (:4000)"]
    O["Transactional Outbox\nPublisher (50 ms poll)"]
    W["BullMQ Worker\nReceipts, PDF, SLA, Expiry"]
  end

  subgraph Data["State & Persistence"]
    PG[("PostgreSQL 16/17\nFORCE RLS + Append-Only Triggers")]
    RD[("Redis 7\nSocket.IO Adapter, Rate Limit, Queues")]
  end

  G <-->|HTTP / WebSocket| A
  C <-->|HTTP / WebSocket| A
  A <-->|withTenantDb / tableflow_app| PG
  O -->|SKIP LOCKED / Fan-out| PG
  O -->|Pub/Sub| A
  A <--> RD
  W <--> RD
  W <--> PG
```

See [docs/architecture.md](docs/architecture.md), [docs/adrs/0001-core-architecture.md](docs/adrs/0001-core-architecture.md), and [docs/api/openapi.json](docs/api/openapi.json) for detailed design and API contracts.

---

## Monorepo Structure

```text
TableFlow/
├── apps/
│   ├── api/        # Fastify 5 API (/v1), auth/RBAC, billing, KDS, Socket.IO gateway & outbox
│   ├── worker/     # BullMQ workers (receipt EN/HI + PDF email, expiry, reconciliation, SLA)
│   ├── guest/      # Next.js 15 Guest PWA (/t/[tableCode], /r/[token], /tv/leaderboard)
│   ├── console/    # Vite + React 19 Staff, KDS, Cashier & Admin Console
│   └── e2e/        # 4-context Playwright suite (Guest A/B, Waiter, Kitchen) + axe/RTL/Vitals
├── packages/
│   ├── shared/     # Pure domain engine: Zod schemas, money/bill math, state machines, deals, i18n
│   ├── db/         # Prisma schema, SQL migrations, FORCE RLS policies, triggers & seed
│   ├── games/      # Deterministic multi-player mini-game engines
│   ├── payments/   # Payment provider boundary (Mock, Stripe, Razorpay)
│   ├── email/      # Localized EN/HI HTML + PDF receipt generator & Mailpit/Resend adapters
│   ├── ui/         # Shared accessible UI primitives & design tokens
│   └── config/     # Shared TypeScript, ESLint & Vitest base configurations
├── infra/          # Docker Compose (dev & prod), Prometheus alert rules & k6 smoke scripts
├── docs/           # ADRs, OpenAPI 3.1 JSON, threat model, runbooks & verification proofs
└── scripts/        # Local stack runner, PG backup/restore drill & tooling
```

---

## Quick Start

Run the full stack locally in under 15 minutes on Linux or macOS.

### Prerequisites

- **Node.js** `>= 20.20.0` (CI runs Node `22`)
- **pnpm** `9.15.4` (`corepack enable`)
- **Docker + Compose** (or local PostgreSQL `16/17` + Redis `7` using `./scripts/with-local-stack.sh`)

### 1. Clone, install & configure environment

```bash
git clone https://github.com/virtual-atharvv/TableFlow.git
cd TableFlow
pnpm install
cp .env.example .env
```

Populate the 5 security variables in `.env`:

- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `GUEST_SESSION_SECRET` (`>= 32` chars): `openssl rand -base64 48`
- `QR_KEY_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY` (32-byte base64 AES-256 keys): `openssl rand -base64 32`

### 2. Start services, migrate & seed Spice & Co. demo venue

**Option A — Docker Compose (PostgreSQL 16, Redis 7, MinIO, Mailpit):**

```bash
docker compose -f infra/docker-compose.yml up -d
DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$DIRECT_DATABASE_URL" pnpm seed
pnpm dev
```

**Option B — Native PostgreSQL 17 + Redis 7 wrapper (no Docker daemon required):**

```bash
./scripts/with-local-stack.sh bash -c '
  DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate &&
  DATABASE_URL="$DIRECT_DATABASE_URL" pnpm seed &&
  pnpm build
'
```

### 3. Local URLs & Seeded Demo Credentials

| Service                         | URL                                                                         |
| ------------------------------- | --------------------------------------------------------------------------- |
| **Guest PWA**                   | `http://localhost:3000` (scan QR link or seeded `/t/T01?...`)               |
| **Staff / KDS / Admin Console** | `http://localhost:5173` (`/floor`, `/orders`, `/kds`, `/cashier`, `/admin`) |
| **API & Socket.IO**             | `http://localhost:4000` (`/healthz`, `/readyz`, `/metrics`)                 |
| **Mailpit UI** (Docker)         | `http://localhost:8025`                                                     |
| **MinIO Console** (Docker)      | `http://localhost:9001`                                                     |

Seeded development accounts (`Spice & Co.`, password `TableFlowDevPass123!`):

- **Owner**: `owner@spiceco.local`
- **Manager / KDS**: `manager@spiceco.local`
- **Waiter**: `waiter1@spiceco.local`

---

## Common Scripts

| Command                                        | Purpose                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm dev`                                     | Run API, Worker, Guest PWA & Staff Console concurrently                  |
| `pnpm build`                                   | Build all packages and production Next.js / Vite bundles                 |
| `pnpm typecheck`                               | TypeScript strict check across all 17 workspace targets                  |
| `pnpm lint`                                    | ESLint across all workspace packages                                     |
| `pnpm format:check`                            | Verify Prettier formatting across repository                             |
| `pnpm test:unit`                               | Fast unit & property tests (`10k` bill/split cases in `packages/shared`) |
| `pnpm test:coverage --force`                   | Run package test suites with enforced CI coverage thresholds             |
| `pnpm --filter @tableflow/db test:integration` | Run PostgreSQL `FORCE ROW LEVEL SECURITY` & trigger verification         |
| `pnpm test:e2e`                                | Run 4-context Playwright E2E + Chromium `axe-core` + RTL + Web Vitals    |
| `pnpm --filter @tableflow/api openapi:export`  | Regenerate [docs/api/openapi.json](docs/api/openapi.json)                |

---

## Verification & Quality Gates

TableFlow maintains adversarial verification logs and automated CI enforcement in [.github/workflows/ci.yml](.github/workflows/ci.yml):

- **Enforced Coverage ([docs/verification/e2e-proof.md](docs/verification/e2e-proof.md), [docs/verification/step5-perf-and-ui-proof.md](docs/verification/step5-perf-and-ui-proof.md))**:
  - `@tableflow/shared`: `99.8%` lines / `97.35%` branches / `100%` functions (`100%` enforced across `money.ts`, `bill.ts`, and `state-machines/**`)
  - `@tableflow/api`: `95.56%` lines / `85.88%` branches / `99.22%` functions under live PostgreSQL + Redis (`ALLOW_DEGRADED_REDIS=false`)
  - Satellite, DB & frontend coverage gates: `@tableflow/db` (`98.93%` L / `84.21%` B unit), `@tableflow/worker` (`88.49%` / `87.71%`), `@tableflow/console`, `@tableflow/guest`, `@tableflow/ui`, `@tableflow/games`, `@tableflow/payments`, `@tableflow/email`
- **Multi-Tenant RLS & Triggers**: Verified dynamically across `>= 40` tenant-scoped tables and append-only triggers (`audit_logs`, `order_events`, `loyalty_ledger`) under both `tableflow_app` and privileged DB roles (`4/4` integration passing).
- **6-Spec Playwright E2E (`pnpm test:e2e`)**: Concurrent Guest A, Guest B, Waiter, and Kitchen browser contexts exercising shared cart ordering, `Confirm -> KDS` (`p95 = 207 ms < 500 ms` SLO), item rejection alternatives, live floor Waiter call pulses, Admin `86` real-time sync, FloorEditor table/QR ops, 2-browser cross-table Tic-Tac-Toe sync, itemized split bills + tips, `payment.failed` retry keeping claims, stale `409` recovery, PostgreSQL settlement verification, real Chromium `axe-core` contrast scans (`0` violations), `?lang=ar` RTL layout, and Chromium Web Vitals (`LCP 232 ms`, `FCP 44 ms`, `CLS 0`).
- **Load & DR Proof**: `k6` `infra/k6/smoke.js` (`p95 = 5.61 ms`, `0%` err) and `tests/load/k6-dining-flow.js` up to `600 VUs` (`208,854` read requests at `785 req/s`, **`p95 = 15.1 ms`**, `0%` failed via Redis public catalog caching).
- **Audit Trail**:
  - [docs/verification/env-proof.md](docs/verification/env-proof.md) — Live PostgreSQL + Redis adapter & backup/restore drill (`702 ms` RTO)
  - [docs/verification/gap-report.md](docs/verification/gap-report.md) — Honest phase ledger & remaining staging items
  - [docs/verification/e2e-proof.md](docs/verification/e2e-proof.md) — 4-context Playwright & Chromium accessibility/RTL results
  - [docs/verification/step5-perf-and-ui-proof.md](docs/verification/step5-perf-and-ui-proof.md) — Live `k6` load optimization & P1/P2/P5/P9 verification
  - [Mind.md](Mind.md) — Live project progress graph, decisions (`D1`–`D14`) & human actions

---

## Operations & Guides

- **Security & Architecture**: [docs/threat-model.md](docs/threat-model.md) · [docs/nfr-verification.md](docs/nfr-verification.md) · [docs/architecture.md](docs/architecture.md)
- **Production IaC & Alerts**: [infra/prod/docker-compose.prod.yml](infra/prod/docker-compose.prod.yml) · [infra/alerts/prometheus-rules.yml](infra/alerts/prometheus-rules.yml) · [.env.production.example](.env.production.example)
- **Load & DR Scripts**: [scripts/backup-restore-drill.sh](scripts/backup-restore-drill.sh) · [tests/load/k6-dining-flow.js](tests/load/k6-dining-flow.js) · [infra/k6/smoke.js](infra/k6/smoke.js)
- **Incident Runbooks**:
  - [Payment Provider Outage](docs/runbooks/payment-provider-outage.md)
  - [Redis Degraded Mode](docs/runbooks/redis-degraded.md)
  - [Database Failover & Restore](docs/runbooks/db-failover-restore.md)
  - [KDS Offline Recovery](docs/runbooks/kds-offline-recovery.md)
  - [Support & Load Shedding](docs/runbooks/support-and-load-shed.md)
- **Rollout Guides**: [Staff Quickstart](docs/guides/staff-quickstart.md) · [Pilot Venue Checklist](docs/guides/pilot-venue-checklist.md)

---

## Contributing

Contributions are welcome! Please read **[CONTRIBUTING.md](CONTRIBUTING.md)** for development setup, architectural invariants (strict PostgreSQL RLS, append-only ledgers, integer money math, coverage rules), Conventional Commit guidelines, and pull request templates in [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) and [.github/ISSUE_TEMPLATE/](.github/ISSUE_TEMPLATE/).

---

## License

No `LICENSE` file has been added to this repository yet. Please contact the repository maintainer before third-party distribution or commercial reuse.
