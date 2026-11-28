# TableFlow

Restaurant floor, kitchen, payment, and guest engagement operating system.

## Monorepo Layout
- `apps/api`: Fastify REST (`/v1`), OpenAPI 3.1 (`/docs`), Socket.IO realtime gateway, Outbox publisher
- `apps/worker`: BullMQ background job processors
- `apps/guest`: Next.js guest web app (PWA)
- `apps/console`: Vite + React staff/KDS/admin console
- `packages/shared`: Pure core schemas, errors, money math, state machines, RBAC, events, i18n
- `packages/db`: Prisma schema, SQL migrations, PostgreSQL RLS, triggers, and tenant-scoped DB helpers
- `packages/ui`, `packages/games`, `packages/payments`, `packages/email`, `packages/config`

## Quick Start (Local)
1. Copy `.env.example` to `.env` and populate the 5 base64 secrets (`openssl rand -base64 48`).
2. Start infra (`docker compose -f infra/docker-compose.yml up -d`) or run local PostgreSQL 17.
3. Install & verify:
```bash
pnpm install
pnpm db:migrate
pnpm build
pnpm test
```

## Ports (Dev)
- Guest Web: `http://localhost:3000`
- Staff/KDS Console: `http://localhost:5173`
- API + Socket.IO: `http://localhost:4000`
- Mailpit: `http://localhost:8025`
- MinIO Console: `http://localhost:9001`
