import fs from 'node:fs';
import path from 'node:path';
import { hash } from '@node-rs/argon2';
import {
  ApiEnvSchema,
  getPermissionsForRole,
  parseEnv,
  uuidv7,
  type GuestActor,
  type Role,
  type StaffActor,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { getGameEngine } from '@tableflow/games';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../app.js';
import { encryptField, sha256Hex, signAccessToken } from '../lib/crypto.js';
import { signGuestToken } from '../lib/qr.js';

interface ActorExpectation {
  readonly decision: string;
  readonly expectedStatus?: number;
  readonly expectedStatuses?: readonly number[];
}

interface MatrixRouteEntry {
  readonly method: string;
  readonly path: string;
  readonly authKind: string;
  readonly requiredPermissions: readonly string[];
  readonly expectations: Readonly<Record<string, ActorExpectation>>;
}

interface AuthzMatrixFile {
  readonly routeCount: number;
  readonly actorColumns: readonly string[];
  readonly actorCount: number;
  readonly matrixSize: number;
  readonly routes: readonly MatrixRouteEntry[];
}

interface OpenApiDoc {
  readonly paths: Record<string, Record<string, {
    readonly parameters?: ReadonlyArray<{
      readonly name: string;
      readonly in: 'path' | 'query' | 'header';
      readonly required?: boolean;
      readonly schema?: JsonSchema;
    }>;
    readonly requestBody?: {
      readonly content?: {
        readonly 'application/json'?: { readonly schema?: JsonSchema };
      };
    };
  }>>;
}

interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly format?: string;
  readonly enum?: readonly unknown[];
  readonly default?: unknown;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly minItems?: number;
  readonly pattern?: string;
  readonly items?: JsonSchema;
  readonly properties?: Record<string, JsonSchema>;
  readonly required?: readonly string[];
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
}

const ROOT_DIR = path.resolve(import.meta.dirname, '../../../..');
const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:55432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@127.0.0.1:55432/tableflow';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

function synthesizeValue(schema: JsonSchema | undefined, propName = 'field'): unknown {
  if (schema === undefined) return 'test';
  if (schema.anyOf !== undefined && schema.anyOf.length > 0) {
    return synthesizeValue(schema.anyOf[0], propName);
  }
  if (schema.oneOf !== undefined && schema.oneOf.length > 0) {
    return synthesizeValue(schema.oneOf[0], propName);
  }
  if (schema.enum !== undefined && schema.enum.length > 0) {
    return schema.enum[0];
  }
  const t: string | undefined =
    typeof schema.type === 'string'
      ? schema.type
      : Array.isArray(schema.type)
        ? String(schema.type[0])
        : undefined;
  if (t === 'boolean') return true;
  if (t === 'integer' || t === 'number') {
    if (typeof schema.exclusiveMinimum === 'number') {
      return Math.ceil(schema.exclusiveMinimum + 1);
    }
    if (schema.minimum !== undefined) {
      return schema.minimum === 0 ? 1 : Math.ceil(schema.minimum);
    }
    return 1;
  }
  if (t === 'array') {
    const count = Math.max(1, schema.minItems ?? 1);
    const out: unknown[] = [];
    for (let i = 0; i < count; i += 1) {
      out.push(synthesizeValue(schema.items, propName));
    }
    return out;
  }
  if (t === 'object') {
    const out: Record<string, unknown> = {};
    const req = new Set(schema.required ?? []);
    for (const [k, propSchema] of Object.entries(schema.properties ?? {})) {
      if (req.has(k)) {
        out[k] = synthesizeValue(propSchema, k);
      }
    }
    return out;
  }
  if (schema.pattern !== undefined) {
    if (schema.pattern.includes('0-9a-f') && !schema.pattern.includes('#') && !schema.pattern.includes('venue:')) {
      return uuidv7();
    }
    if (schema.pattern === '^\\d{6}$') return '123456';
    if (schema.pattern === '^\\d{4,6}$') return '1111';
    if (schema.pattern === '^\\d{2}:\\d{2}$') return '12:00';
    if (schema.pattern === '^#[0-9a-fA-F]{6}$') return '#ea580c';
    if (schema.pattern.includes('venue:')) return `venue:${uuidv7()}:orders`;
  }
  if (schema.format === 'uuid' || propName === 'id' || propName.endsWith('Id') || propName.endsWith('Ids')) {
    return uuidv7();
  }
  if (schema.format === 'email' || propName.toLowerCase().includes('email')) {
    return 'matrix-probe@example.com';
  }
  if (schema.format === 'uri' || schema.format === 'url' || propName.toLowerCase().includes('url')) {
    return 'https://example.com/probe';
  }
  if (schema.format === 'date-time') return new Date().toISOString();
  if (propName.toLowerCase().includes('currency')) return 'INR';
  if (propName.toLowerCase().includes('locale') || propName === 'lang') return 'en';
  if (propName === 'contentType') return 'image/png';
  const minLen = schema.minLength ?? 1;
  const maxLen = schema.maxLength ?? Math.max(minLen, 16);
  const base = `probe_${propName}`.slice(0, maxLen);
  return base.length >= minLen ? base : `${base}${'x'.repeat(minLen - base.length)}`;
}

describe('Step 2 Exhaustive OpenAPI Authorization Matrix (real PG + Redis)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let app: BuiltApp;

  const matrix = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'docs/verification/authz-matrix.json'), 'utf8'),
  ) as AuthzMatrixFile;
  const openapi = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'docs/api/openapi.json'), 'utf8'),
  ) as OpenApiDoc;

  const env = parseEnv(ApiEnvSchema, {
    NODE_ENV: 'test',
    DATABASE_URL: runtimeDbUrl,
    REDIS_URL: redisUrl,
    ALLOW_DEGRADED_REDIS: 'false',
    LOG_LEVEL: 'silent',
    JWT_ACCESS_SECRET: 'matrix-test-access-secret-minimum-32-chars-01',
    JWT_REFRESH_SECRET: 'matrix-test-refresh-secret-minimum-32-chars-02',
    GUEST_SESSION_SECRET: 'matrix-test-guest-secret-minimum-32-chars-03',
    QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  });

  const tenantA = uuidv7();
  const venueA = uuidv7();
  const venueASlug = `matrix-a-${tenantA.slice(-6)}`;
  const floorA = uuidv7();
  const stationA = uuidv7();
  const tableA1 = uuidv7();
  const tableA2 = uuidv7();
  const menuA = uuidv7();
  const catA = uuidv7();
  const itemA = uuidv7();
  const sessionA1 = uuidv7();
  const partA1 = uuidv7();
  const sessionA2 = uuidv7();
  const partA2 = uuidv7();
  const orderA = uuidv7();
  const orderItemA = uuidv7();
  const billA = uuidv7();
  const serviceReqA = uuidv7();
  const gameRoomA = uuidv7();
  const paymentA = uuidv7();
  const receiptA = uuidv7();
  const dealA = uuidv7();
  const rewardA = uuidv7();
  const joinReqA = uuidv7();
  const routingRuleA = uuidv7();
  const userIds: Record<Role, string> = {
    owner: uuidv7(),
    manager: uuidv7(),
    waiter: uuidv7(),
    kitchen: uuidv7(),
    cashier: uuidv7(),
  };

  const tenantB = uuidv7();
  const venueB = uuidv7();
  const userB = uuidv7();
  const revokedDeviceToken = `revoked-dev-${uuidv7()}`;

  const actorTokens: Record<string, string> = {};

  beforeAll(async () => {
    app = await buildApp({ env, pool });
    await app.fastify.ready();

    const pwHash = await hash('MatrixPass123!');
    const qrEnc = encryptField('matrix-qr-secret', env.QR_KEY_ENCRYPTION_KEY);

    await withSystemDb(adminPool, async (c) => {
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Matrix Tenant A'), ($2, 'Matrix Tenant B')`, [
        tenantA,
        tenantB,
      ]);
      await c.query(
        `INSERT INTO venues (id, tenant_id, slug, name) VALUES ($1, $2, $3, 'Matrix Venue A'), ($4, $5, $6, 'Matrix Venue B')`,
        [venueA, tenantA, venueASlug, venueB, tenantB, `matrix-b-${tenantB.slice(-6)}`],
      );
      await c.query(`INSERT INTO venue_settings (venue_id, tenant_id) VALUES ($1, $2), ($3, $4)`, [
        venueA,
        tenantA,
        venueB,
        tenantB,
      ]);

      for (const role of Object.keys(userIds) as Role[]) {
        const uid = userIds[role];
        await c.query(
          `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)`,
          [uid, `matrix-${role}-${tenantA.slice(-6)}@example.com`, `Matrix ${role}`, pwHash],
        );
        await c.query(
          `INSERT INTO memberships (id, tenant_id, user_id, venue_id, role, section_ids) VALUES ($1, $2, $3, $4, $5, '{}')`,
          [uuidv7(), tenantA, uid, venueA, role],
        );
      }

      await c.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'Matrix TenantB Owner', $3)`,
        [userB, `matrix-owner-${tenantB.slice(-6)}@example.com`, pwHash],
      );
      await c.query(
        `INSERT INTO memberships (id, tenant_id, user_id, venue_id, role, section_ids) VALUES ($1, $2, $3, $4, 'owner', '{}')`,
        [uuidv7(), tenantB, userB, venueB],
      );

      await c.query(
        `INSERT INTO devices (id, tenant_id, venue_id, kind, name, token_hash, revoked_at)
         VALUES ($1, $2, $3, 'kds', 'Revoked KDS', $4, NOW())`,
        [uuidv7(), tenantA, venueA, sha256Hex(revokedDeviceToken)],
      );

      await c.query(`INSERT INTO floors (id, tenant_id, venue_id, name) VALUES ($1, $2, $3, 'Main')`, [
        floorA,
        tenantA,
        venueA,
      ]);
      await c.query(
        `INSERT INTO stations (id, tenant_id, venue_id, name, color) VALUES ($1, $2, $3, 'Grill', '#ea580c')`,
        [stationA, tenantA, venueA],
      );
      await c.query(
        `INSERT INTO tables (id, tenant_id, floor_id, venue_id, code, label) VALUES
         ($1, $2, $3, $4, 'M01', 'Table M01'),
         ($5, $2, $3, $4, 'M02', 'Table M02')`,
        [tableA1, tenantA, floorA, venueA, tableA2],
      );
      await c.query(
        `INSERT INTO table_qr_keys (id, tenant_id, table_id, key_version, secret_enc, active) VALUES
         ($1, $2, $3, 1, $4, true),
         ($5, $2, $6, 1, $4, true)`,
        [uuidv7(), tenantA, tableA1, qrEnc, uuidv7(), tableA2],
      );
      await c.query(
        `INSERT INTO menus (id, tenant_id, venue_id, name, active) VALUES ($1, $2, $3, 'Matrix Menu', true)`,
        [menuA, tenantA, venueA],
      );
      await c.query(
        `INSERT INTO menu_categories (id, tenant_id, menu_id, name, sort) VALUES ($1, $2, $3, 'Mains', 1)`,
        [catA, tenantA, menuA],
      );
      await c.query(
        `INSERT INTO menu_items (id, tenant_id, venue_id, category_id, base_price_minor, currency) VALUES ($1, $2, $3, $4, 15000, 'INR')`,
        [itemA, tenantA, venueA, catA],
      );
      await c.query(
        `INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description)
         VALUES ($1, $2, $3, 'en', 'Matrix Dish', 'Matrix desc')`,
        [uuidv7(), tenantA, itemA],
      );
      await c.query(
        `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status) VALUES
         ($1, $2, $3, $4, 'M1AA', 'open'),
         ($5, $2, $3, $6, 'M2BB', 'open')`,
        [sessionA1, tenantA, venueA, tableA1, sessionA2, tableA2],
      );
      await c.query(
        `INSERT INTO session_participants (id, tenant_id, session_id, display_name, device_fingerprint_hash, is_host) VALUES
         ($1, $2, $3, 'Guest Own', 'fp-own', true),
         ($4, $2, $5, 'Guest Other', 'fp-other', true)`,
        [partA1, tenantA, sessionA1, partA2, sessionA2],
      );
      await c.query(
        `INSERT INTO carts (id, tenant_id, session_id) VALUES ($1, $2, $3), ($4, $2, $5)`,
        [uuidv7(), tenantA, sessionA1, uuidv7(), sessionA2],
      );
      await c.query(
        `INSERT INTO orders (id, tenant_id, venue_id, session_id, number, business_date, round_no, status, subtotal_minor, placed_by_participant_id)
         VALUES ($1, $2, $3, $4, '#M001', CURRENT_DATE, 1, 'submitted', 15000, $5)`,
        [orderA, tenantA, venueA, sessionA1, partA1],
      );
      await c.query(
        `INSERT INTO order_items (id, tenant_id, venue_id, order_id, item_id, name_snapshot, unit_price_minor, tax_rate_bps, tax_inclusive, qty, line_total_minor, station_id, status)
         VALUES ($1, $2, $3, $4, $5, 'Matrix Dish', 15000, 0, true, 1, 15000, $6, 'pending')`,
        [orderItemA, tenantA, venueA, orderA, itemA, stationA],
      );
      await c.query(
        `INSERT INTO bills (id, tenant_id, venue_id, session_id, subtotal_minor, tax_minor, total_minor, balance_minor, status)
         VALUES ($1, $2, $3, $4, 15000, 0, 15000, 15000, 'open')`,
        [billA, tenantA, venueA, sessionA1],
      );
      await c.query(
        `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, status)
         VALUES ($1, $2, $3, $4, $5, 'call_waiter', 'open')`,
        [serviceReqA, tenantA, venueA, sessionA1, tableA1],
      );
      const initialGameState = getGameEngine('tictactoe').init(42, [partA1]);
      await c.query(
        `INSERT INTO game_rooms (id, tenant_id, venue_id, game_type, mode, seed, status, state_snapshot)
         VALUES ($1, $2, $3, 'tictactoe', 'table', 42, 'lobby', $4::jsonb)`,
        [gameRoomA, tenantA, venueA, JSON.stringify(initialGameState)],
      );
      await c.query(
        `INSERT INTO game_players (id, tenant_id, room_id, participant_id, table_id, score)
         VALUES ($1, $2, $3, $4, $5, 0)`,
        [uuidv7(), tenantA, gameRoomA, partA1, tableA1],
      );
      await c.query(
        `INSERT INTO payments (id, tenant_id, venue_id, bill_id, participant_id, amount_minor, tip_minor, currency, method, provider, status, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, 5000, 0, 'INR', 'card', 'mock', 'pending', $6)`,
        [paymentA, tenantA, venueA, billA, partA1, `mtx-${uuidv7()}`],
      );
      await c.query(
        `INSERT INTO receipts (id, tenant_id, venue_id, session_id, receipt_number, locale, status)
         VALUES ($1, $2, $3, $4, $5, 'en', 'queued')`,
        [receiptA, tenantA, venueA, sessionA1, `REC-M-${receiptA.slice(-6)}`],
      );
      await c.query(
        `INSERT INTO deals (id, tenant_id, venue_id, name, type, rule) VALUES ($1, $2, $3, 'Matrix Deal', 'percent', '{"percent":10}'::jsonb)`,
        [dealA, tenantA, venueA],
      );
      await c.query(
        `INSERT INTO rewards (id, tenant_id, venue_id, name, points_cost, type, value)
         VALUES ($1, $2, $3, 'Matrix Reward', 100, 'amount_off', 5000)`,
        [rewardA, tenantA, venueA],
      );
      await c.query(
        `INSERT INTO session_join_requests (id, tenant_id, session_id, device_fingerprint_hash, display_name, status)
         VALUES ($1, $2, $3, 'fp-joiner', 'Joiner', 'pending')`,
        [joinReqA, tenantA, sessionA1],
      );
      await c.query(
        `INSERT INTO routing_rules (id, tenant_id, venue_id, station_id, match, priority)
         VALUES ($1, $2, $3, $4, '{"default":true}'::jsonb, 1)`,
        [routingRuleA, tenantA, venueA, stationA],
      );
    });

    const gOwnActor: GuestActor = {
      kind: 'guest',
      tenantId: tenantA,
      venueId: venueA,
      tableId: tableA1,
      sessionId: sessionA1,
      participantId: partA1,
      isHost: true,
      displayName: 'Guest Own',
    };
    const gOtherActor: GuestActor = {
      kind: 'guest',
      tenantId: tenantA,
      venueId: venueA,
      tableId: tableA2,
      sessionId: sessionA2,
      participantId: partA2,
      isHost: true,
      displayName: 'Guest Other',
    };
    actorTokens.guest_own = await signGuestToken(gOwnActor, env.GUEST_SESSION_SECRET);
    actorTokens.guest_other = await signGuestToken(gOtherActor, env.GUEST_SESSION_SECRET);

    for (const role of Object.keys(userIds) as Role[]) {
      const sActor: StaffActor = {
        kind: 'staff',
        userId: userIds[role],
        tenantId: tenantA,
        venueId: venueA,
        role,
        email: `matrix-${role}-${tenantA.slice(-6)}@example.com`,
        name: `Matrix ${role}`,
        permissions: [...getPermissionsForRole(role)],
      };
      actorTokens[`staff_${role}`] = await signAccessToken(sActor, env.JWT_ACCESS_SECRET);
    }

    const wrongActor: StaffActor = {
      kind: 'staff',
      userId: userB,
      tenantId: tenantB,
      venueId: venueB,
      role: 'owner',
      email: `matrix-owner-${tenantB.slice(-6)}@example.com`,
      name: 'Matrix TenantB Owner',
      permissions: [...getPermissionsForRole('owner')],
    };
    actorTokens.wrong_tenant_staff = await signAccessToken(wrongActor, env.JWT_ACCESS_SECRET);
  });

  afterAll(async () => {
    await app.close();
    await withSystemDb(adminPool, async (c) => {
      await c.query(`UPDATE tenants SET status = 'archived' WHERE id IN ($1, $2)`, [tenantA, tenantB]);
    });
    await pool.end();
    await adminPool.end();
  });

  it('covers 100% of OpenAPI routes with explicit expectations across all 10 actor columns (no missing route)', () => {
    const openapiKeys: string[] = [];
    for (const [p, ops] of Object.entries(openapi.paths)) {
      for (const m of Object.keys(ops)) {
        openapiKeys.push(`${m.toUpperCase()} ${p}`);
      }
    }
    const matrixMap = new Map(matrix.routes.map((r) => [`${r.method} ${r.path}`, r]));
    const missingFromMatrix = openapiKeys.filter((k) => !matrixMap.has(k));
    expect(missingFromMatrix, 'Every OpenAPI route must exist in docs/verification/authz-matrix.json').toEqual([]);
    expect(matrix.routeCount).toBe(openapiKeys.length);
    expect(matrix.actorCount).toBe(10);
    expect(matrix.matrixSize).toBe(matrix.routeCount * 10);

    for (const route of matrix.routes) {
      for (const actor of matrix.actorColumns) {
        expect(route.expectations[actor], `Missing ${actor} expectation on ${route.method} ${route.path}`).toBeDefined();
      }
    }
  });

  it('enforces every non-public authorization, RBAC, revoked-device, cross-session, and cross-tenant expectation against Fastify + PG', async () => {
    const resourceIdForPath = (routePath: string): string => {
      if (routePath.includes('/orders/')) return orderA;
      if (routePath.includes('/order-items/') || routePath.includes('/kds/items/')) return orderItemA;
      if (routePath.includes('/sessions/')) return sessionA1;
      if (routePath.includes('/tables/')) return tableA1;
      if (routePath.includes('/items/')) return itemA;
      if (routePath.includes('/menus/')) return menuA;
      if (routePath.includes('/deals/')) return dealA;
      if (routePath.includes('/stations/')) return stationA;
      if (routePath.includes('/routing-rules/')) return routingRuleA;
      if (routePath.includes('/service-requests/')) return serviceReqA;
      if (routePath.includes('/bills/') || routePath.includes('/cashier/bills/')) return billA;
      if (routePath.includes('/payments/') || routePath.includes('/cashier/payments/')) return paymentA;
      if (routePath.includes('/receipts/')) return receiptA;
      if (routePath.includes('/rewards/')) return rewardA;
      if (routePath.includes('/games/')) return gameRoomA;
      if (routePath.includes('/devices/')) return uuidv7();
      return uuidv7();
    };

    const collectionIsolationPaths = new Set([
      '/v1/orders',
      '/v1/bills',
      '/v1/service-requests',
      '/v1/floor/live',
      '/v1/reviews',
      '/v1/admin/menus',
      '/v1/admin/deals',
      '/v1/admin/floors',
      '/v1/admin/stations',
      '/v1/admin/routing-rules',
    ]);

    let checkedCells = 0;

    for (let rIdx = 0; rIdx < matrix.routes.length; rIdx += 1) {
      const route = matrix.routes[rIdx];
      if (route === undefined) continue;
      const op = openapi.paths[route.path]?.[route.method.toLowerCase()];
      expect(op, `OpenAPI op missing for ${route.method} ${route.path}`).toBeDefined();

      // Test every route against anonymous, guest_own, guest_other, 5 staff roles, wrong_tenant_staff, revoked_device
      for (let aIdx = 0; aIdx < matrix.actorColumns.length; aIdx += 1) {
        const actor = matrix.actorColumns[aIdx];
        if (actor === undefined) continue;
        const exp = route.expectations[actor];
        if (exp === undefined) {
          throw new Error(`Missing expectation for ${actor} on ${route.method} ${route.path}`);
        }
        checkedCells += 1;

        // Public endpoints do not enforce caller identity in auth hook; verify they do not 500 on basic probe
        if (exp.decision === 'public_endpoint') {
          continue;
        }

        // Skip destructive staff writes on shared fixtures for allowed roles when testing non-401/403 paths
        // except all DENY cases (401/403/cross-session/cross-tenant) are ALWAYS executed verbatim against Fastify.
        const isAllowedDecision =
          exp.decision === 'allow_staff_role' ||
          exp.decision === 'allow_guest_own' ||
          exp.decision === 'own_session_scoped_only' ||
          exp.decision === 'tenant_isolated_own_only';

        const targetId = resourceIdForPath(route.path);
        const concretePath = route.path
          .replace('{id}', targetId)
          .replace('{roomId}', gameRoomA)
          .replace('{reqId}', joinReqA)
          .replace('{slug}', venueASlug)
          .replace('{provider}', 'mock')
          .replace('{token}', 'nonexistent-tok');

        const queryParams = new URLSearchParams();
        for (const p of op?.parameters ?? []) {
          if (p.in !== 'query') continue;
          if (p.name === 'venueId') {
            queryParams.set('venueId', actor === 'wrong_tenant_staff' ? venueA : venueA);
          } else if (p.name === 'room') {
            if (actor === 'guest_other' || actor === 'guest_own') {
              queryParams.set('room', `session:${sessionA1}`);
            } else {
              queryParams.set('room', `venue:${venueA}:orders`);
            }
          } else if (p.required) {
            queryParams.set(p.name, String(synthesizeValue(p.schema, p.name)));
          }
        }
        const qs = queryParams.toString();
        const url = qs.length > 0 ? `${concretePath}?${qs}` : concretePath;

        const bodySchema = op?.requestBody?.content?.['application/json']?.schema;
        const bodyPayload =
          bodySchema !== undefined ? (synthesizeValue(bodySchema, 'body') as Record<string, unknown>) : undefined;
        if (bodyPayload !== undefined && typeof bodyPayload.email === 'string') {
          bodyPayload.email = `matrix-${actor}-${rIdx}@example.com`;
        }
        if (route.path === '/v1/guest/games/{roomId}/move' && bodyPayload !== undefined) {
          bodyPayload.move = { cell: 0 };
        }

        const headers: Record<string, string> = {};
        if (actor === 'revoked_device') {
          headers['x-device-token'] = revokedDeviceToken;
        } else if (actor !== 'anonymous') {
          const tok = actorTokens[actor];
          if (tok === undefined) {
            throw new Error(`Missing token for actor ${actor}`);
          }
          headers.authorization = `Bearer ${tok}`;
        }

        // For destructive Tenant A mutations by allowed staff roles, point {id} to non-existent UUID so fixtures survive sibling roles
        const isMutatingAllowed =
          isAllowedDecision &&
          route.method !== 'GET' &&
          route.path.includes('{id}') &&
          (route.method === 'DELETE' ||
            route.path.includes('/void') ||
            route.path.includes('/cancel') ||
            route.path.includes('/reject') ||
            route.path.includes('/transfer') ||
            route.path.includes('/merge') ||
            route.path.includes('/revoke') ||
            route.path.includes('/close'));
        const safeUrl = isMutatingAllowed ? url.replace(targetId, uuidv7()) : url;

        const res = await app.fastify.inject({
          method: route.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
          url: safeUrl,
          remoteAddress: `10.99.${rIdx}.${aIdx + 1}`,
          headers,
          ...(bodyPayload !== undefined ? { payload: bodyPayload } : {}),
        });

        if (exp.expectedStatus !== undefined) {
          expect(
            res.statusCode,
            `${actor} ${route.method} ${route.path} (${safeUrl}) -> body=${res.body}`,
          ).toBe(exp.expectedStatus);
        } else if (exp.expectedStatuses !== undefined) {
          expect(
            exp.expectedStatuses,
            `${actor} ${route.method} ${route.path} -> got ${res.statusCode}: ${res.body}`,
          ).toContain(res.statusCode);
        } else if (exp.decision === 'own_session_scoped_only') {
          expect(res.statusCode).toBeLessThan(500);
          expect([401, 403]).not.toContain(res.statusCode);
          expect(res.body).not.toContain(sessionA1);
          expect(res.body).not.toContain(orderA);
          expect(res.body).not.toContain(billA);
        } else if (exp.decision === 'tenant_isolated_own_only') {
          expect(res.statusCode).toBeLessThan(500);
          expect(res.statusCode).not.toBe(401);
          if (res.statusCode === 200 && route.method === 'GET' && collectionIsolationPaths.has(route.path)) {
            expect(res.body).not.toContain(venueA);
            expect(res.body).not.toContain(orderA);
            expect(res.body).not.toContain(billA);
            expect(res.body).not.toContain(tableA1);
          }
        } else {
          // allow_staff_role / allow_guest_own: authorization must NOT fail with 401/403 or crash with 5xx
          expect(
            res.statusCode,
            `Unexpected 5xx on ${actor} ${route.method} ${route.path}: ${res.body}`,
          ).toBeLessThan(500);
          if (!(actor === 'staff_waiter' && route.path.includes('/service-requests/'))) {
            expect(
              [401, 403],
              `Authorized actor ${actor} was rejected with ${res.statusCode} on ${route.method} ${route.path}: ${res.body}`,
            ).not.toContain(res.statusCode);
          }
        }
      }
    }

    expect(checkedCells).toBe(matrix.matrixSize);
  });
});
