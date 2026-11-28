# TableFlow Threat Model (OWASP ASVS L2 Target)

_Last updated: 2026-11-28 (Phase P0)_

## 1. Assets & Trust Boundaries

1. **Money & Ledger Integrity**: Bills, bill lines, payments, refunds, loyalty ledgers.
2. **Order & Kitchen State**: Table sessions, carts, submitted/confirmed orders, KDS tickets, allergen flags.
3. **Tenancy Isolation**: Restaurant groups (`tenants`) and physical venues (`venues`) sharing a multi-tenant Postgres cluster.
4. **Credentials & PII**: Staff passwords/PINs/TOTP secrets, guest emails/phones, provider API secrets, Wi-Fi passwords, QR signing keys.

### Trust Boundaries
- **TB1**: Untrusted Guest Phone -> Guest Web App / Public & Guest REST/WS API.
- **TB2**: Shared Tablet / KDS Screen -> Staff Console / Device-Enrolled API & WS Rooms.
- **TB3**: Payment / Email Providers -> Webhook Endpoints (`POST /v1/webhooks/*`).
- **TB4**: Application Runtime -> PostgreSQL (non-superuser `tableflow_app` role with enforced RLS).

## 2. Threat Matrix & Mitigations

| ID | Threat | Attack Vector | Mitigation | Phase |
|---|---|---|---|---|
| T1 | Cross-tenant data leak | Buggy SQL/ORM query omitting `tenant_id` | PostgreSQL RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) with `SET LOCAL app.tenant_id` per transaction via non-bypass role `tableflow_app`; automated schema-wide cross-tenant test | P0 |
| T2 | Credential brute force / stuffing | High-rate login or PIN guessing | Argon2id (`m=64MB, t=3, p=1`), Redis token-bucket rate limits (5/min/IP+email), account/device lockout backoff, optional TOTP for Owner/Manager | P0 |
| T3 | Refresh token theft / replay | Stolen HttpOnly cookie replayed after rotation | Rotating refresh tokens with token family tracking; reuse of an invalidated token immediately revokes the entire family | P0 |
| T4 | Privilege escalation / missing authZ | Accessing admin/cashier routes as waiter/guest/KDS | Deny-by-default route metadata auditor (`auth` policy required on every route), single RBAC `preHandler`, plus service-layer defense-in-depth assertion | P0 |
| T5 | Forged / guessed table QR | Enumerating table IDs/codes remotely | 128-bit truncated HMAC-SHA256 signature (`k`) per table key version, rotatable keys, `staff_code` / `host_approval` join modes, geofence soft-check | P2 |
| T6 | Price or total tampering | Client modifying prices, discounts, or totals | Server-side authoritative pricing & bill calculation; order items snapshot menu prices; optimistic `version` check returns 409 on stale bill | P3/P7 |
| T7 | Payment replay / double capture | Duplicate webhook or redirect race | Provider webhook signature verification, unique `webhook_events (provider, event_id)` dedupe, idempotent payment state machine, reconciliation worker | P7 |
| T8 | PCI scope creep | Handling PAN/CVV on backend or logs | SAQ-A only: provider-hosted fields/wallet sheets; zero PAN/CVV fields in schemas or DB; pino log redaction | P0/P7 |
| T9 | XSS via dish notes / guest names | Injecting scripts in notes rendered on KDS/console | Strict Zod length/charset checks, React escaping, strict CSP headers (`frame-ancestors 'none'`, no inline scripts) | P0/P3 |
| T10 | CSRF on cookie sessions | Cross-site form/fetch mutation | `SameSite=Lax`, `HttpOnly`, explicit CORS allow-list, Origin verification on state-changing cookie routes | P0 |
| T11 | Secrets & PII exposure | DB dump or log leak | Env-only secrets (Zod-validated at boot), AES-256-GCM encryption at rest (`DATA_ENCRYPTION_KEY`) + blind index, pino PII redaction | P0 |
| T12 | Realtime room eavesdropping / DoS | Joining another venue/session WS room or flooding | JWT/device/guest handshake auth, server-side per-room authorization check, payload size limits, per-room rate limits | P0 |
| T13 | CSV formula injection & unauthorized analytics export | Leading `=`, `+`, `-`, `@` in menu/item names or missing audit | Formula neutralization (`'` prefix), `Permission.REPORTS_VIEW`, mandatory `'report.export'` entry in append-only `audit_logs` | P10 |
| T14 | Cross-tenant IDOR on admin settings / deals | Supplying foreign `venueId` or `dealId` in authenticated staff call | Server `resolveVenueForTenant` + PG `FORCE ROW LEVEL SECURITY` (`404` on foreign IDs) tested in `admin-ops-security.integration.test.ts` | P10 |

## 3. OWASP ASVS L2 Verification Checklist (Phase P10)

- [x] V1/V2 Auth: Argon2id (`m=65536, t=3, p=1`), rotating refresh tokens w/ family revocation, TOTP MFA for privileged roles, lockout/rate-limit.
- [x] V4 Access Control: Deny-by-default route policy auditor + `preHandler` RBAC + service-layer `assertPermission` + PostgreSQL `FORCE ROW LEVEL SECURITY`.
- [x] V5 Validation & Output Encoding: Strict Zod request/response schemas, HTML escaping in dark-mode receipts, CSV formula escaping.
- [x] V7/V8 Data Protection & Privacy: AES-256-GCM PII & Wi-Fi password encryption, HMAC-SHA256 QR/receipt tokens, PCI SAQ-A boundary (zero PAN/CVV), append-only financial/audit triggers.
- [x] V14 Config & Headers: Fail-fast Zod env parsing at boot, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`.
