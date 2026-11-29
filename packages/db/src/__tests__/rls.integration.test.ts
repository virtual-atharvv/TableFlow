import { uuidv7 } from '@tableflow/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgPool } from '../client.js';
import { withSystemDb, withTenantDb } from '../context.js';

const runtimeDatabaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDatabaseUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('PostgreSQL RLS & schema integrity (real Postgres)', () => {
  const appPool = createPgPool(runtimeDatabaseUrl);
  const adminPool = createPgPool(adminDatabaseUrl);

  const tenantA = uuidv7();
  const tenantB = uuidv7();
  const venueA = uuidv7();
  const venueB = uuidv7();

  beforeAll(async () => {
    await withSystemDb(adminPool, async (client) => {
      await client.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Tenant A'), ($2, 'Tenant B')`, [
        tenantA,
        tenantB,
      ]);
      await client.query(
        `INSERT INTO venues (id, tenant_id, slug, name) VALUES ($1, $2, $3, 'Venue A'), ($4, $5, $6, 'Venue B')`,
        [venueA, tenantA, `venue-a-${tenantA}`, venueB, tenantB, `venue-b-${tenantB}`],
      );
    });
  });

  afterAll(async () => {
    await withSystemDb(adminPool, async (client) => {
      await client.query(`UPDATE tenants SET status = 'archived' WHERE id IN ($1, $2)`, [
        tenantA,
        tenantB,
      ]);
    });
    await appPool.end();
    await adminPool.end();
  });

  it('enforces ENABLE and FORCE ROW LEVEL SECURITY on every table with tenant_id', async () => {
    const res = await adminPool.query<{
      table_name: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT c.table_name, pc.relrowsecurity, pc.relforcerowsecurity
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      JOIN pg_class pc
        ON pc.relname = c.table_name
      JOIN pg_namespace pn
        ON pn.oid = pc.relnamespace AND pn.nspname = 'public'
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.column_name = 'tenant_id'
      ORDER BY c.table_name
    `);

    expect(res.rows.length).toBeGreaterThanOrEqual(40);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.table_name} must enable RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.table_name} must force RLS`).toBe(true);
    }
  });

  it('denies cross-tenant reads and writes across every tenant_id table dynamically', async () => {
    const tablesRes = await adminPool.query<{ table_name: string }>(`
      SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.column_name = 'tenant_id'
      ORDER BY c.table_name
    `);

    // 1. Without tenant context, non-bypass app role sees 0 rows in every tenant_id table
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      for (const { table_name } of tablesRes.rows) {
        const rowsRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM "${table_name}"`,
        );
        expect(rowsRes.rows[0]?.cnt, `No context must return 0 for ${table_name}`).toBe(0);
      }
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    // 2. Tenant A cannot read Tenant B venues, and cannot insert into Tenant B
    await withTenantDb(appPool, tenantA, async (tx) => {
      const visibleVenues = await tx.query<{ id: string; tenant_id: string }>(
        `SELECT id, tenant_id FROM venues WHERE id IN ($1, $2)`,
        [venueA, venueB],
      );
      expect(visibleVenues.rows).toHaveLength(1);
      expect(visibleVenues.rows[0]?.id).toBe(venueA);

      await expect(
        tx.query(`INSERT INTO sections (id, tenant_id, venue_id, name, color) VALUES ($1, $2, $3, 'Patio', '#fff')`, [
          uuidv7(),
          tenantB,
          venueB,
        ]),
      ).rejects.toThrow(/row-level security policy/);
    });

    // 3. Tenant A cannot update Tenant B records
    await withTenantDb(appPool, tenantA, async (tx) => {
      const upd = await tx.query(`UPDATE venues SET name = 'Hacked' WHERE id = $1`, [venueB]);
      expect(upd.rowCount).toBe(0);
    });

    // 4. Verify across ALL tenant_id tables that cross-tenant SELECT, UPDATE, and DELETE touch 0 rows under Tenant A RLS
    const appendOnlyTables = new Set(['audit_logs', 'order_events', 'loyalty_ledger']);
    await withTenantDb(appPool, tenantA, async (tx) => {
      for (const { table_name } of tablesRes.rows) {
        const sel = await tx.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM "${table_name}" WHERE tenant_id = $1`,
          [tenantB],
        );
        expect(sel.rows[0]?.cnt, `Cross-tenant SELECT leak on ${table_name}`).toBe(0);

        if (appendOnlyTables.has(table_name)) {
          await tx.query('SAVEPOINT sp_append_upd');
          await expect(
            tx.query(`UPDATE "${table_name}" SET tenant_id = tenant_id WHERE tenant_id = $1`, [tenantB]),
          ).rejects.toThrow(/permission denied|append-only|immutable/i);
          await tx.query('ROLLBACK TO SAVEPOINT sp_append_upd');

          await tx.query('SAVEPOINT sp_append_del');
          await expect(
            tx.query(`DELETE FROM "${table_name}" WHERE tenant_id = $1`, [tenantB]),
          ).rejects.toThrow(/permission denied|append-only|immutable/i);
          await tx.query('ROLLBACK TO SAVEPOINT sp_append_del');
        } else {
          const upd = await tx.query(
            `UPDATE "${table_name}" SET tenant_id = tenant_id WHERE tenant_id = $1`,
            [tenantB],
          );
          expect(upd.rowCount, `Cross-tenant UPDATE leak on ${table_name}`).toBe(0);

          const del = await tx.query(`DELETE FROM "${table_name}" WHERE tenant_id = $1`, [tenantB]);
          expect(del.rowCount, `Cross-tenant DELETE leak on ${table_name}`).toBe(0);
        }
      }
    });
  });

  it('enforces append-only triggers on audit_logs, order_events, and loyalty_ledger', async () => {
    const auditId = uuidv7();
    const orderEventId = uuidv7();
    const loyaltyId = uuidv7();

    await withTenantDb(appPool, tenantA, async (tx) => {
      await tx.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_type, action, entity) VALUES ($1, $2, 'staff', 'login', 'user')`,
        [auditId, tenantA],
      );
      await tx.query(
        `INSERT INTO order_events (id, tenant_id, order_id, actor_type, event_type) VALUES ($1, $2, $3, 'staff', 'confirmed')`,
        [orderEventId, tenantA, uuidv7()],
      );
      await tx.query(
        `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id) VALUES ($1, $2, $3, 50, 'review', 'ref-1')`,
        [loyaltyId, tenantA, uuidv7()],
      );
    });

    // Test both runtime role privilege guard AND superuser trigger guard on every append-only table
    for (const [poolName, targetPool] of [
      ['appPool', appPool],
      ['adminPool', adminPool],
    ] as const) {
      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [auditId]),
        ),
        `${poolName} UPDATE audit_logs must fail`,
      ).rejects.toThrow();
      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`DELETE FROM audit_logs WHERE id = $1`, [auditId]),
        ),
        `${poolName} DELETE audit_logs must fail`,
      ).rejects.toThrow();

      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`UPDATE order_events SET event_type = 'tampered' WHERE id = $1`, [orderEventId]),
        ),
        `${poolName} UPDATE order_events must fail`,
      ).rejects.toThrow();
      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`DELETE FROM order_events WHERE id = $1`, [orderEventId]),
        ),
        `${poolName} DELETE order_events must fail`,
      ).rejects.toThrow();

      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`UPDATE loyalty_ledger SET delta = 9999 WHERE id = $1`, [loyaltyId]),
        ),
        `${poolName} UPDATE loyalty_ledger must fail`,
      ).rejects.toThrow();
      await expect(
        withTenantDb(targetPool, tenantA, (tx) =>
          tx.query(`DELETE FROM loyalty_ledger WHERE id = $1`, [loyaltyId]),
        ),
        `${poolName} DELETE loyalty_ledger must fail`,
      ).rejects.toThrow();
    }
  });

  it('enforces single active session per table via partial unique index', async () => {
    const floorId = uuidv7();
    const tableId = uuidv7();
    await withTenantDb(appPool, tenantA, async (tx) => {
      await tx.query(`INSERT INTO floors (id, tenant_id, venue_id, name) VALUES ($1, $2, $3, 'Main')`, [
        floorId,
        tenantA,
        venueA,
      ]);
      await tx.query(
        `INSERT INTO tables (id, tenant_id, floor_id, venue_id, code, label) VALUES ($1, $2, $3, $4, 'T01', 'Table 1')`,
        [tableId, tenantA, floorId, venueA],
      );
      await tx.query(
        `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status) VALUES ($1, $2, $3, $4, 'ABCD', 'closed')`,
        [uuidv7(), tenantA, venueA, tableId],
      );
      await tx.query(
        `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status) VALUES ($1, $2, $3, $4, 'EFGH', 'open')`,
        [uuidv7(), tenantA, venueA, tableId],
      );
      await expect(
        tx.query(
          `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status) VALUES ($1, $2, $3, $4, 'IJKL', 'ordering')`,
          [uuidv7(), tenantA, venueA, tableId],
        ),
      ).rejects.toThrow(/duplicate key value/);
    });
  });
});
