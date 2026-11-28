# ADR 0001: Core Foundation, RLS Enforcement, and Graceful Redis Fallback

- **Status**: Accepted
- **Date**: 2026-11-28

## Context
TableFlow requires strict multi-tenant isolation enforced by PostgreSQL RLS (§5.2), high-availability REST operations even if Redis degrades (§14), and strict TypeScript/Zod boundaries across client and server (§1.3).

## Decision
1. Separate PostgreSQL migration ownership (`tableflow` / `postgres`) from runtime application access (`tableflow_app` with `NOSUPERUSER NOBYPASSRLS`), and apply `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all tenant-scoped tables.
2. Scope all tenant queries via `withTenantDb(tenantId, fn)` which runs an explicit transaction setting `set_config('app.tenant_id', tenantId, true)`. System operations (login email resolution, tenant onboarding, cross-tenant worker sweeps) explicitly opt into `withSystemDb(fn)` which sets `set_config('app.bypass_rls', 'on', true)`.
3. Wrap Redis dependencies (rate limiter, Socket.IO adapter) behind resilient adapters that use Redis when healthy and degrade cleanly to in-memory/local behavior if Redis is offline, reporting status on `/readyz`.

## Consequences
- Cross-tenant leaks from missing `WHERE tenant_id` clauses are blocked by PostgreSQL itself and verified by automated schema-wide integration tests.
- Local development and CI/resilience drills degrade safely when Redis is unavailable.
