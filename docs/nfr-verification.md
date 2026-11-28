# Non-Functional Requirements (§14) & Verification Evidence

_Last verified: 2026-11-28 (Phase P10)_

## 1. Performance & Payload Budgets

| Budget / Target | Spec Requirement | Observed Verification | Status |
|---|---|---|---|
| Public menu response size | `< 120 KB gz` | Verified on Spice & Co. 45-dish EN/HI catalog (`catalog.integration.test.ts` + ETag 304) | Pass |
| Guest PWA menu route (`/t/[tableCode]`) | Initial route JS `<= 150 KB gz` | Next.js 15 build output: route `49.8 kB`, First Load JS `155 kB` uncompressed (~52 KB gz shared) | Pass |
| Confirm -> KDS outbox latency | `< 500 ms` p95 venue-local | `staff-orders.integration.test.ts` measures confirm -> outbox emit `< 500 ms` against real PG17 | Pass |
| Service request tap -> floor event | `< 1 s` p95 | `service-requests.integration.test.ts` real Socket.IO + PG17 verification | Pass |
| k6 Load & 2x/5x Spike Script | `300 concurrent tables`, `p95 read <= 150ms`, `write <= 300ms` | Scenario script authored & parameterized in [k6-dining-flow.js](../../tests/load/k6-dining-flow.js) + [smoke.js](../../infra/k6/smoke.js) | Scripted (requires runtime load target) |

## 2. Accessibility (WCAG 2.2 AA) & Internationalization

| Area | Verification Method | Evidence |
|---|---|---|
| Guest PWA screens | Automated `axe-core` scan (menu, item sheet, cart, call waiter, split bill, pay, receipt, review, engage/Wi-Fi/games) | Zero violations (`apps/guest/src/components/GuestDiningApp.test.tsx`) |
| Staff Console screens | Automated `axe-core` scan (nav, `/admin` Menu/Deals/Reports/Settings/Audit, `/floor`, `/orders`, `/kds`, `/cashier`) | Zero violations (`apps/console/src/App.test.tsx`) |
| Translations & RTL | Key parity across EN & HI dictionaries, ICU interpolation, `pseudoLocalize()` ~35% overflow check, `getLocaleDirection()` (`ar`/`he`/`ur` -> `rtl`) | Automated checks (`packages/shared/src/__tests__/events-env-i18n.test.ts`) |

## 3. Resilience, Chaos & Graceful Degradation

| Scenario | Verified Behavior | Evidence |
|---|---|---|
| Redis unavailable (`ECONNREFUSED`) | API continues serving REST requests in degraded mode (`ALLOW_DEGRADED_REDIS=true`), `/readyz` reports `status: "degraded"` cleanly, fallback rate limiter active | `crypto-rate.unit.test.ts` & boot checks |
| KDS / Guest WebSocket disconnect | Client reconnects via `GET /v1/sync?room=...&sinceSeq=...` and receives missed ordered `EventEnvelope` stream without duplicate state | `kds.integration.test.ts` (60s drop chaos simulation) & `engagement.integration.test.ts` |
| Stale payment / offline worker crash | `reconcileStalePendingPayments` repairs stuck payments; BullMQ `receipts.ts` retries failed deliveries up to 8 exponential backoff attempts | `billing.integration.test.ts` & `apps/worker/src/receipts.test.ts` |

## 4. Security & Privacy (OWASP ASVS L2)

| Control | Verification |
|---|---|
| Cross-tenant DB isolation | PostgreSQL `FORCE ROW LEVEL SECURITY` verified across all 45+ tables + negative Tenant A -> Tenant B integration matrix (`admin-ops-security.integration.test.ts`, `db` RLS tests) |
| RBAC matrix defense-in-depth | Endpoint `preHandler` + service-layer `assertPermission` verified across `owner`, `manager`, `waiter`, `kitchen`, `cashier` (`admin-ops-security.integration.test.ts`) |
| Money & Immutability | Append-only DB triggers block `UPDATE`/`DELETE` on `audit_logs`, `order_events`, `loyalty_ledger`; CSV exports neutralize formula injection (`=`, `+`, `-`, `@`) and emit audit records |
| Headers & Cookies | Security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`), `HttpOnly; SameSite=Lax`, AES-256-GCM PII encryption |
