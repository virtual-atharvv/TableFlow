# TableFlow Architecture Overview

## Topology
TableFlow is organized as a pnpm + Turborepo TypeScript monorepo:
- `apps/api`: Fastify REST API (`/v1`), OpenAPI 3.1 generator, Socket.IO realtime gateway, and transactional outbox publisher.
- `apps/worker`: BullMQ background processors (email, payment reconciliation, idle session expiry, reports, loyalty reconciliation).
- `apps/guest`: Next.js App Router mobile-first PWA for QR guests.
- `apps/console`: Vite + React SPA for Floor, Orders, Cashier, KDS, and Admin.
- `packages/shared`: Pure core domain logic (Zod schemas, money math, bill engine, state machines, routing rules, RBAC permissions, event schemas, i18n keys).
- `packages/db`: Prisma schema, raw SQL migrations, PostgreSQL RLS enforcement, append-only ledger triggers, and typed transaction context helpers (`withTenantDb`, `withSystemDb`).
- `packages/ui`, `packages/games`, `packages/payments`, `packages/email`, `packages/config`.

## Core Architectural Invariants
1. **Pure Core, Impure Shell**: Money math, state transitions, routing, and game engines live in `packages/shared` and `packages/games` as side-effect-free functions.
2. **PostgreSQL Row-Level Security**: Every tenant-scoped table has `tenant_id`, `ENABLE ROW LEVEL SECURITY`, and `FORCE ROW LEVEL SECURITY`. Runtime queries execute under `tableflow_app` (`NOSUPERUSER NOBYPASSRLS`) inside transactions with `SELECT set_config('app.tenant_id', $1, true)`.
3. **Transactional Outbox**: Domain writes insert `outbox_events` rows inside the same SQL transaction as state changes. The outbox publisher polls unpublished events (`FOR UPDATE SKIP LOCKED`), relays them to Socket.IO rooms (via Redis adapter when available), and marks `published_at`.
4. **Graceful Redis Degradation**: If Redis is unreachable, REST endpoints remain operational using database persistence and an in-memory rate-limit/event fallback while `/readyz` accurately reflects degraded Redis state.
