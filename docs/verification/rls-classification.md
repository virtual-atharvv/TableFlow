# PostgreSQL Exhaustive Public Table Classification (`pg_catalog`)

Source query: `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, ... FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'` executed in [rls.integration.test.ts](../../packages/db/src/__tests__/rls.integration.test.ts).

## Summary Counts
- **Total `public` base tables (`N`)**: **`62`**
- **(a) RLS Enabled + Forced + Tenant Policy**: **`58`** (`57` tables with `tenant_id` column + `1` root `tenants` table)
- **(b) Explicit Allowlist (no tenant RLS)**: **`4`**
- **Unclassified child/join tables lacking `tenant_id`**: **`0`** (every child/join table denormalizes `tenant_id` with `ENABLE` + `FORCE ROW LEVEL SECURITY`)

## (a) RLS-Enforced Tenant Tables (`58`)
- Root (`1`, policy on `id = app.tenant_id`): `tenants`
- `tenant_id`-scoped (`57`, policy on `tenant_id = app.tenant_id`):
  `audit_logs`, `bill_adjustments`, `bill_lines`, `bills`, `cart_items`, `carts`, `deals`, `devices`, `feature_flags`, `feedback_private`, `floors`, `game_players`, `game_rooms`, `guest_profiles`, `idempotency_keys`, `item_allergens`, `item_media`, `item_modifier_groups`, `item_translations`, `item_variants`, `job_failures`, `leaderboards`, `loyalty_accounts`, `loyalty_ledger`, `media`, `memberships`, `menu_categories`, `menu_items`, `menus`, `modifier_groups`, `modifiers`, `order_events`, `order_item_modifiers`, `order_items`, `orders`, `outbox_events`, `payment_allocations`, `payments`, `receipts`, `redemptions`, `refresh_tokens`, `refunds`, `reviews`, `rewards`, `routing_rules`, `sections`, `service_requests`, `session_join_requests`, `session_participants`, `stations`, `table_qr_keys`, `table_sessions`, `tables`, `tax_classes`, `venue_settings`, `venues`, `wifi_configs`

## (b) Explicit Non-RLS Allowlist (`4`)

| Table | `relrowsecurity` | `has_tenant_id` | Written Justification |
|---|---:|---:|---|
| `_prisma_migrations` | `false` | `false` | Prisma migration history ledger managed strictly under privileged migration connection (`DIRECT_DATABASE_URL`); zero tenant business data. |
| `allergens` | `false` | `false` | System-wide immutable allergen reference lookup (`code`, `name`, `icon`); referenced by tenant-isolated `item_allergens` (`FORCE ROW LEVEL SECURITY`). |
| `users` | `false` | `false` | Global staff identity table allowing one human user to hold memberships across multiple tenants via RLS-enforced `memberships`; queried only during login/auth/membership resolution. |
| `webhook_events` | `false` | `false` | Global webhook idempotency ledger (`provider`, `external_id`, `payload`); written only after HMAC/signature verification under `withSystemDb` before/without tenant RLS context. |
