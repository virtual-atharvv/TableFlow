# TableFlow

QR-based restaurant ordering, kitchen display system (KDS), live floor management, split billing/payments, receipts/reviews, Wi-Fi gating, loyalty, and realtime table games operating system.

## Monorepo Architecture
- `apps/api`: Fastify 5 REST API (`/v1`), OpenAPI 3.1 (`/docs/api/openapi.json`), Socket.IO realtime gateway, and transactional outbox publisher
- `apps/worker`: BullMQ background processors (receipt emails + PDF attachments with exponential backoff, idle session expiry, payment reconciliation, SLA escalation)
- `apps/guest`: Next.js 15 mobile-first guest PWA (`/t/[tableCode]`, `/r/[token]`, `/tv/leaderboard`)
- `apps/console`: Vite + React 19 staff/KDS/admin console (`/floor`, `/orders`, `/cashier`, `/kds`, `/admin`)
- `packages/shared`: Pure core domain logic (Zod schemas, money/bill/split engine, deals rule simulator, state machines, station routing, KDS timers, RBAC, i18n EN/HI + RTL)
- `packages/db`: Prisma schema, SQL migrations (`0001`–`0003`), PostgreSQL `FORCE ROW LEVEL SECURITY`, append-only triggers, and §21 Spice & Co. seed
- `packages/games`, `packages/payments`, `packages/email`, `packages/ui`, `packages/config`

## Quick Start (< 15 Minutes on Linux / Kali / macOS)
1. Copy `.env.example` to `.env` and set 5 secrets (`openssl rand -base64 48`).
2. Start infra with Docker (`docker compose -f infra/docker-compose.yml up -d`) OR use the bundled PostgreSQL 17 wrapper (`./scripts/with-local-pg.sh ...`).
3. Install, migrate, seed, build, and verify:
```bash
pnpm install
./scripts/with-local-pg.sh bash -c 'DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate && pnpm seed && pnpm build && pnpm test'
```

## Ports (Local Dev)
- Guest Web: `http://localhost:3000`
- Staff/KDS Console: `http://localhost:5173`
- API + Socket.IO: `http://localhost:4000` (`GET /healthz`, `GET /readyz`, `GET /metrics`)
- Mailpit: `http://localhost:8025` · MinIO: `http://localhost:9001`

## Production, Operations & Documentation
- Architecture & ADRs: [docs/architecture.md](docs/architecture.md), [docs/adrs/0001-core-architecture.md](docs/adrs/0001-core-architecture.md)
- Security & NFR Evidence: [docs/threat-model.md](docs/threat-model.md), [docs/nfr-verification.md](docs/nfr-verification.md)
- Production IaC & Alerts: [infra/prod/docker-compose.prod.yml](infra/prod/docker-compose.prod.yml), [infra/alerts/prometheus-rules.yml](infra/alerts/prometheus-rules.yml)
- Backup/Restore Drill: `scripts/backup-restore-drill.sh`
- Load Tests (k6): `tests/load/k6-dining-flow.js`, `infra/k6/smoke.js`
- Runbooks: `docs/runbooks/` (`payment-provider-outage.md`, `redis-degraded.md`, `db-failover-restore.md`, `kds-offline-recovery.md`, `support-and-load-shed.md`)
- Staff & Pilot Guides: `docs/guides/` (`staff-quickstart.md`, `pilot-venue-checklist.md`)
