# Contributing to TableFlow

Thank you for contributing to **TableFlow**! This repository is structured as a pnpm + Turborepo monorepo with strict multi-tenant PostgreSQL Row-Level Security (RLS), pure-core domain logic in `@tableflow/shared`, real Redis + PostgreSQL integration tests, and multi-context Playwright E2E coverage.

---

## 1. Prerequisites

| Tool                    | Supported Version           | Notes                                           |
| ----------------------- | --------------------------- | ----------------------------------------------- |
| **Node.js**             | `>= 20.20.0` (CI runs `22`) | Recommended via `nvm` or Corepack               |
| **pnpm**                | `9.15.4`                    | Matches root `packageManager` field             |
| **PostgreSQL**          | `16` or `17`                | Docker `postgres:16-alpine` or local PG 17      |
| **Redis**               | `7`                         | Docker `redis:7-alpine` or local `redis-server` |
| **Playwright Chromium** | `@playwright/test@1.65.1`   | Required for `pnpm test:e2e`                    |

---

## 2. Local Development Setup

### 1) Install dependencies & configure environment

```bash
pnpm install
cp .env.example .env
```

Generate required keys in `.env`:

- 3 signing secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `GUEST_SESSION_SECRET`, >= 32 chars): `openssl rand -base64 48`
- 2 encryption keys (`QR_KEY_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`, 32-byte base64): `openssl rand -base64 32`

> **Never commit `.env`**. Only `.env.example` and `.env.production.example` (placeholders only) are tracked by Git.

### 2) Start infrastructure

Choose either Docker Compose or the bundled local PostgreSQL + Redis wrapper:

```bash
# Option A: Docker Compose (Postgres 16, Redis 7, MinIO, Mailpit)
docker compose -f infra/docker-compose.yml up -d
DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$DIRECT_DATABASE_URL" pnpm seed

# Option B: Native PostgreSQL 17 + Redis 7 wrapper (no Docker daemon required)
./scripts/with-local-stack.sh bash -c '
  DATABASE_URL="$DIRECT_DATABASE_URL" pnpm db:migrate &&
  DATABASE_URL="$DIRECT_DATABASE_URL" pnpm seed &&
  pnpm build
'
```

### 3) Run applications in watch mode

```bash
pnpm dev
```

- Guest Menu PWA (`apps/guest`): `http://localhost:3000`
- Staff / KDS / Admin Console (`apps/console`): `http://localhost:5173`
- API + Socket.IO (`apps/api`): `http://localhost:4000` (`GET /healthz`, `GET /readyz`, `GET /metrics`)

---

## 3. Coding Standards & Architectural Invariants

1. **Tenant Isolation (`FORCE ROW LEVEL SECURITY`)**: Every tenant-scoped table MUST have `tenant_id`, `ENABLE ROW LEVEL SECURITY`, and `FORCE ROW LEVEL SECURITY`. Runtime requests must execute under the non-superuser `tableflow_app` role via `withTenantDb`.
2. **Append-Only Audit & Ledgers**: `audit_logs`, `order_events`, and `loyalty_ledger` enforce immutable triggers (`UPDATE`/`DELETE` rejected even for privileged roles). Never alter rows in those tables.
3. **Integer Minor Units Only**: Store and compute money strictly in integer minor units (`paise` / `cents`) via `@tableflow/shared` `money.ts` and `bill.ts` — floating-point currency math is forbidden.
4. **Coverage Thresholds Enforced in CI**:
   - `@tableflow/shared`: `>= 95%` lines/branches/functions/statements, with **`100%`** required on `src/money.ts`, `src/bill.ts`, and `src/state-machines/**/*.ts`.
   - `@tableflow/api`: `>= 85%` lines/branches/functions/statements under real PostgreSQL + Redis (`ALLOW_DEGRADED_REDIS=false`).
   - UI & satellite packages (`console`, `guest`, `worker`, `ui`, `games`, `payments`, `email`): `>= 70%`.
5. **No Mocked Databases/Caches in Integration**: Integration tests must run against real PostgreSQL and Redis (`ALLOW_DEGRADED_REDIS=false`).
6. **OpenAPI Export**: Whenever you add or modify routes/schemas in `apps/api`, regenerate [docs/api/openapi.json](docs/api/openapi.json):
   ```bash
   pnpm --filter @tableflow/api openapi:export
   ```

---

## 4. Verification Before Opening a PR

Run the full quality gate locally before pushing:

```bash
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm test:coverage --force
pnpm --filter @tableflow/db test:integration
```

If you modify Guest, Console, Realtime, Auth, or Billing flows, also run the 4-context Playwright E2E + Chromium accessibility/RTL/Web Vitals suite (with Postgres & Redis active):

```bash
NEXT_PUBLIC_API_URL=http://localhost:4000 VITE_API_URL=http://localhost:4000 pnpm build
pnpm test:e2e
```

---

## 5. Commit Messages & Pull Requests

- Use **Conventional Commits**:
  - `feat(scope): ...` — new capability
  - `fix(scope): ...` — bug fix
  - `test(scope): ...` — new or updated unit, integration, or E2E coverage
  - `docs(scope): ...` — documentation updates
  - `chore(scope): ...` — build, CI, or tooling maintenance
- Keep pull requests small, focused, and accompanied by real command output from the checks above. Use the templates in `.github/PULL_REQUEST_TEMPLATE.md` and `.github/ISSUE_TEMPLATE/`.
