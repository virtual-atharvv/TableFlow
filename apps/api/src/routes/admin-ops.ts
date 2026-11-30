import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AdminDealCreateSchema,
  AdminDealPatchSchema,
  AdminDealViewSchema,
  AdminReportQuerySchema,
  AdminReportResponseSchema,
  AdminSettingsPatchSchema,
  AdminSettingsViewSchema,
  AppError,
  assertPermission,
  DealSimulateRequestSchema,
  DealSimulateResponseSchema,
  ErrorCode,
  evaluateCartDeals,
  Permission,
  UuidSchema,
  uuidv7,
  type AdminDealView,
  type AdminSettingsView,
  type DealType,
  type EvaluableDeal,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { invalidatePublicVenueCache } from '../lib/public-cache.js';
import type { RedisManager } from '../lib/redis.js';
import type { AuthenticatedActor } from '../plugins/auth.js';

function requirePermittedActor(
  request: FastifyRequest,
  permission: Permission,
): AuthenticatedActor {
  const actor = request.actor;
  if (actor === undefined) {
    throw new AppError({
      code: ErrorCode.AUTH_UNAUTHORIZED,
      httpStatus: 401,
      message: 'Authentication required',
    });
  }
  assertPermission(actor.role, permission);
  return actor;
}

function getAuditActorId(actor: AuthenticatedActor): string {
  return actor.kind === 'staff' ? actor.userId : actor.deviceId;
}

function parseNullableNum(val: string | null | undefined): number | null {
  return val !== null && val !== undefined ? Number(val) : null;
}

function requireFirstRow<T>(rows: readonly T[], message: string): T {
  const first = rows[0];
  if (first === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message,
    });
  }
  return first;
}

function escapeCsvCell(val: string | number | boolean | null): string {
  const raw = val === null ? '' : String(val);
  const sanitized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (
    sanitized.includes(',') ||
    sanitized.includes('"') ||
    sanitized.includes('\n') ||
    sanitized.includes('\r')
  ) {
    return `"${sanitized.replaceAll('"', '""')}"`;
  }
  return sanitized;
}

async function insertAudit(
  client: pg.PoolClient,
  actor: AuthenticatedActor,
  request: FastifyRequest,
  entry: {
    readonly action: string;
    readonly entity: string;
    readonly entityId: string;
    readonly before?: unknown;
    readonly after?: unknown;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip, ua)
     VALUES ($1, $2, $3, 'user', $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
    [
      uuidv7(),
      actor.tenantId,
      getAuditActorId(actor),
      entry.action,
      entry.entity,
      entry.entityId,
      entry.before !== undefined ? JSON.stringify(entry.before) : null,
      entry.after !== undefined ? JSON.stringify(entry.after) : null,
      request.ip,
      request.headers['user-agent'] ?? null,
    ],
  );
}

async function resolveVenueForTenant(
  client: pg.PoolClient,
  requestedVenueId: string | undefined,
): Promise<{ readonly id: string; readonly timezone: string; readonly currency: string }> {
  const res =
    requestedVenueId !== undefined
      ? await client.query<{ id: string; timezone: string; currency: string }>(
          `SELECT id, timezone, currency FROM venues WHERE id = $1 LIMIT 1`,
          [requestedVenueId],
        )
      : await client.query<{ id: string; timezone: string; currency: string }>(
          `SELECT id, timezone, currency FROM venues ORDER BY created_at ASC LIMIT 1`,
        );

  const v = requireFirstRow(res.rows, 'Venue not found for tenant');
  return { id: v.id, timezone: v.timezone, currency: v.currency.trim() };
}

interface DealRow {
  readonly id: string;
  readonly venue_id: string;
  readonly name: string;
  readonly type: DealType;
  readonly rule: Record<string, unknown>;
  readonly schedule: Record<string, unknown>;
  readonly stackable: boolean;
  readonly priority: number;
  readonly active_from: Date | null;
  readonly active_to: Date | null;
  readonly auto_apply: boolean;
}

function mapDealRow(r: DealRow): AdminDealView {
  return {
    id: r.id,
    venueId: r.venue_id,
    name: r.name,
    type: r.type,
    rule: r.rule,
    schedule: r.schedule,
    stackable: r.stackable,
    priority: r.priority,
    activeFrom: r.active_from?.toISOString() ?? null,
    activeTo: r.active_to?.toISOString() ?? null,
    autoApply: r.auto_apply,
  };
}

interface SettingsRow {
  readonly venue_id: string;
  readonly slug: string;
  readonly name: string;
  readonly timezone: string;
  readonly default_locale: string;
  readonly supported_locales: string[];
  readonly currency: string;
  readonly brand_theme: Record<string, unknown>;
  readonly receipt_footer: string | null;
  readonly google_place_id: string | null;
  readonly features: Record<string, unknown> | null;
  readonly order_mode: 'staff_confirm' | 'auto_accept' | 'table_prepay' | null;
  readonly session_join_mode: 'open' | 'staff_code' | 'host_approval' | null;
  readonly max_open_orders_per_session: number | null;
  readonly order_cooldown_s: number | null;
  readonly service_charge_bps: number | null;
  readonly tip_presets_bps: number[] | null;
  readonly tip_default_bps: number | null;
  readonly tax_mode: 'exclusive' | 'inclusive' | null;
  readonly rounding: 'none' | 'nearest_unit' | null;
  readonly wifi_gate: 'always' | 'after_first_order' | 'after_payment' | null;
  readonly idle_session_minutes: number | null;
  readonly payment_methods_enabled: string[] | null;
}

function mapSettingsRow(r: SettingsRow): AdminSettingsView {
  return {
    venueId: r.venue_id,
    slug: r.slug,
    name: r.name,
    timezone: r.timezone,
    defaultLocale: r.default_locale,
    supportedLocales: r.supported_locales,
    currency: r.currency.trim(),
    brandTheme: r.brand_theme,
    receiptFooter: r.receipt_footer,
    googlePlaceId: r.google_place_id,
    features: r.features ?? {},
    orderMode: r.order_mode ?? 'staff_confirm',
    sessionJoinMode: r.session_join_mode ?? 'open',
    maxOpenOrdersPerSession: r.max_open_orders_per_session ?? 10,
    orderCooldownS: r.order_cooldown_s ?? 15,
    serviceChargeBps: r.service_charge_bps ?? 0,
    tipPresetsBps: r.tip_presets_bps ?? [500, 1000, 1500],
    tipDefaultBps: r.tip_default_bps ?? 0,
    taxMode: r.tax_mode ?? 'exclusive',
    rounding: r.rounding ?? 'none',
    wifiGate: r.wifi_gate ?? 'after_first_order',
    idleSessionMinutes: r.idle_session_minutes ?? 180,
    paymentMethodsEnabled: r.payment_methods_enabled ?? ['card', 'cash'],
  };
}

const SETTINGS_SELECT_SQL = `
  SELECT v.id AS venue_id, v.slug, v.name, v.timezone, v.default_locale, v.supported_locales,
         v.currency, v.brand_theme, v.receipt_footer, v.google_place_id,
         s.features, s.order_mode, s.session_join_mode, s.max_open_orders_per_session,
         s.order_cooldown_s, s.service_charge_bps, s.tip_presets_bps, s.tip_default_bps,
         s.tax_mode, s.rounding, s.wifi_gate, s.idle_session_minutes, s.payment_methods_enabled
  FROM venues v
  LEFT JOIN venue_settings s ON s.venue_id = v.id
`;

export function registerAdminOpsRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  redis?: RedisManager,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/admin/deals',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-deals'],
        summary: 'List venue deals and promo rules',
        querystring: z.object({ venueId: UuidSchema.optional() }),
        response: { 200: z.object({ venueId: UuidSchema, deals: z.array(AdminDealViewSchema) }) },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.MENU_EDIT);
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, request.query.venueId);
        const res = await client.query<DealRow>(
          `SELECT id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply
           FROM deals
           WHERE venue_id = $1 AND deleted_at IS NULL
           ORDER BY priority DESC, id ASC`,
          [venue.id],
        );
        return { venueId: venue.id, deals: res.rows.map(mapDealRow) };
      });
    },
  );

  typed.post(
    '/v1/admin/deals',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-deals'],
        summary: 'Create a promotional deal rule',
        body: AdminDealCreateSchema,
        response: { 201: AdminDealViewSchema },
      },
    },
    async (request, reply) => {
      const actor = requirePermittedActor(request, Permission.MENU_EDIT);
      const created = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, request.body.venueId);
        const id = uuidv7();
        const res = await client.query<DealRow>(
          `INSERT INTO deals (
             id, tenant_id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10::timestamptz, $11::timestamptz, $12)
           RETURNING id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply`,
          [
            id,
            actor.tenantId,
            venue.id,
            request.body.name,
            request.body.type,
            JSON.stringify(request.body.rule),
            JSON.stringify(request.body.schedule),
            request.body.stackable,
            request.body.priority,
            request.body.activeFrom ?? null,
            request.body.activeTo ?? null,
            request.body.autoApply,
          ],
        );
        const deal = mapDealRow(requireFirstRow(res.rows, 'Failed to create deal'));
        await insertAudit(client, actor, request, {
          action: 'deal.create',
          entity: 'deal',
          entityId: id,
          after: deal,
        });
        return deal;
      });
      await invalidatePublicVenueCache(redis, pool, created.venueId);
      return reply.code(201).send(created);
    },
  );

  typed.patch(
    '/v1/admin/deals/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-deals'],
        summary: 'Update deal rule, priority, stacking, or schedule',
        params: z.object({ id: UuidSchema }),
        body: AdminDealPatchSchema,
        response: { 200: AdminDealViewSchema },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.MENU_EDIT);
      const updated = await withTenantDb(pool, actor.tenantId, async (client) => {
        const beforeRes = await client.query<DealRow>(
          `SELECT id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply
           FROM deals
           WHERE id = $1 AND deleted_at IS NULL
           FOR UPDATE`,
          [request.params.id],
        );
        const before = requireFirstRow(beforeRes.rows, 'Deal not found');
        const b = request.body;
        const afterRes = await client.query<DealRow>(
          `UPDATE deals
           SET name = $2,
               type = $3,
               rule = $4::jsonb,
               schedule = $5::jsonb,
               stackable = $6,
               priority = $7,
               active_from = $8::timestamptz,
               active_to = $9::timestamptz,
               auto_apply = $10,
               updated_at = NOW()
           WHERE id = $1
           RETURNING id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply`,
          [
            before.id,
            b.name ?? before.name,
            b.type ?? before.type,
            JSON.stringify(b.rule ?? before.rule),
            JSON.stringify(b.schedule ?? before.schedule),
            b.stackable ?? before.stackable,
            b.priority ?? before.priority,
            b.activeFrom !== undefined ? b.activeFrom : before.active_from,
            b.activeTo !== undefined ? b.activeTo : before.active_to,
            b.autoApply ?? before.auto_apply,
          ],
        );
        const after = mapDealRow(requireFirstRow(afterRes.rows, 'Deal not found'));
        await insertAudit(client, actor, request, {
          action: 'deal.update',
          entity: 'deal',
          entityId: before.id,
          before: mapDealRow(before),
          after,
        });
        return after;
      });
      await invalidatePublicVenueCache(redis, pool, updated.venueId);
      return updated;
    },
  );

  typed.delete(
    '/v1/admin/deals/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-deals'],
        summary: 'Soft-delete a deal',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ deleted: z.literal(true), id: UuidSchema }) },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.MENU_EDIT);
      const deletedRow = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ id: string; venue_id: string }>(
          `UPDATE deals SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING id, venue_id`,
          [request.params.id],
        );
        const row = requireFirstRow(res.rows, 'Deal not found');
        await insertAudit(client, actor, request, {
          action: 'deal.delete',
          entity: 'deal',
          entityId: request.params.id,
        });
        return row;
      });
      await invalidatePublicVenueCache(redis, pool, deletedRow.venue_id);
      return { deleted: true as const, id: deletedRow.id };
    },
  );

  typed.post(
    '/v1/admin/deals/simulate',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-deals'],
        summary: 'Simulate "What does this cart cost?" against active venue deals and schedules',
        body: DealSimulateRequestSchema,
        response: { 200: DealSimulateResponseSchema },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.MENU_EDIT);
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, request.body.venueId);
        const dealsRes = await client.query<DealRow>(
          `SELECT id, venue_id, name, type, rule, schedule, stackable, priority, active_from, active_to, auto_apply
           FROM deals
           WHERE venue_id = $1 AND deleted_at IS NULL`,
          [venue.id],
        );
        const evalDeals: EvaluableDeal[] = dealsRes.rows.map((d) => ({
          id: d.id,
          name: d.name,
          type: d.type,
          rule: d.rule,
          schedule: d.schedule,
          stackable: d.stackable,
          priority: d.priority,
          activeFrom: d.active_from,
          activeTo: d.active_to,
          autoApply: d.auto_apply,
        }));
        const atUtc = request.body.at !== undefined ? new Date(request.body.at) : new Date();
        return evaluateCartDeals(evalDeals, request.body.items, {
          atUtc,
          venueTimeZone: venue.timezone,
        });
      });
    },
  );

  typed.get(
    '/v1/admin/settings',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['admin-settings'],
        summary: 'Read venue configuration, branding, tax, service charge, and feature flags',
        querystring: z.object({ venueId: UuidSchema.optional() }),
        response: { 200: AdminSettingsViewSchema },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.SETTINGS_EDIT);
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, request.query.venueId);
        const res = await client.query<SettingsRow>(`${SETTINGS_SELECT_SQL} WHERE v.id = $1 LIMIT 1`, [
          venue.id,
        ]);
        return mapSettingsRow(requireFirstRow(res.rows, 'Venue settings not found'));
      });
    },
  );

  typed.patch(
    '/v1/admin/settings',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['admin-settings'],
        summary: 'Update venue settings and feature flags (audited)',
        body: AdminSettingsPatchSchema,
        response: { 200: AdminSettingsViewSchema },
      },
    },
    async (request) => {
      const actor = requirePermittedActor(request, Permission.SETTINGS_EDIT);
      const after = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, request.body.venueId);
        const currentRes = await client.query<SettingsRow>(
          `${SETTINGS_SELECT_SQL} WHERE v.id = $1 FOR UPDATE OF v`,
          [venue.id],
        );
        const before = mapSettingsRow(requireFirstRow(currentRes.rows, 'Venue not found'));
        const b = request.body;

        await client.query(
          `UPDATE venues
           SET name = $2,
               timezone = $3,
               default_locale = $4,
               supported_locales = $5::text[],
               brand_theme = $6::jsonb,
               receipt_footer = $7,
               google_place_id = $8,
               updated_at = NOW()
           WHERE id = $1`,
          [
            venue.id,
            b.name ?? before.name,
            b.timezone ?? before.timezone,
            b.defaultLocale ?? before.defaultLocale,
            b.supportedLocales ?? before.supportedLocales,
            JSON.stringify(b.brandTheme ?? before.brandTheme),
            b.receiptFooter !== undefined ? b.receiptFooter : before.receiptFooter,
            b.googlePlaceId !== undefined ? b.googlePlaceId : before.googlePlaceId,
          ],
        );

        await client.query(
          `INSERT INTO venue_settings (
             venue_id, tenant_id, features, order_mode, session_join_mode, max_open_orders_per_session,
             order_cooldown_s, service_charge_bps, tip_presets_bps, tip_default_bps, tax_mode, rounding,
             wifi_gate, idle_session_minutes, payment_methods_enabled
           ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9::integer[], $10, $11, $12, $13, $14, $15::text[])
           ON CONFLICT (venue_id) DO UPDATE SET
             features = EXCLUDED.features,
             order_mode = EXCLUDED.order_mode,
             session_join_mode = EXCLUDED.session_join_mode,
             max_open_orders_per_session = EXCLUDED.max_open_orders_per_session,
             order_cooldown_s = EXCLUDED.order_cooldown_s,
             service_charge_bps = EXCLUDED.service_charge_bps,
             tip_presets_bps = EXCLUDED.tip_presets_bps,
             tip_default_bps = EXCLUDED.tip_default_bps,
             tax_mode = EXCLUDED.tax_mode,
             rounding = EXCLUDED.rounding,
             wifi_gate = EXCLUDED.wifi_gate,
             idle_session_minutes = EXCLUDED.idle_session_minutes,
             payment_methods_enabled = EXCLUDED.payment_methods_enabled,
             updated_at = NOW()`,
          [
            venue.id,
            actor.tenantId,
            JSON.stringify(b.features ?? before.features),
            b.orderMode ?? before.orderMode,
            b.sessionJoinMode ?? before.sessionJoinMode,
            b.maxOpenOrdersPerSession ?? before.maxOpenOrdersPerSession,
            b.orderCooldownS ?? before.orderCooldownS,
            b.serviceChargeBps ?? before.serviceChargeBps,
            b.tipPresetsBps ?? before.tipPresetsBps,
            b.tipDefaultBps ?? before.tipDefaultBps,
            b.taxMode ?? before.taxMode,
            b.rounding ?? before.rounding,
            b.wifiGate ?? before.wifiGate,
            b.idleSessionMinutes ?? before.idleSessionMinutes,
            b.paymentMethodsEnabled ?? before.paymentMethodsEnabled,
          ],
        );

        const afterRes = await client.query<SettingsRow>(`${SETTINGS_SELECT_SQL} WHERE v.id = $1`, [
          venue.id,
        ]);
        const after = mapSettingsRow(requireFirstRow(afterRes.rows, 'Venue not found'));

        await insertAudit(client, actor, request, {
          action: 'settings.update',
          entity: 'venue',
          entityId: venue.id,
          before,
          after,
        });

        return after;
      });
      await invalidatePublicVenueCache(redis, pool, after.venueId);
      return after;
    },
  );

  typed.get(
    '/v1/admin/reports',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.REPORTS_VIEW] } },
      schema: {
        tags: ['admin-reports'],
        summary: 'Analytics report: sales, tips, payment mix, speed of service, reviews & CSV export',
        querystring: AdminReportQuerySchema,
        response: {
          200: z.union([AdminReportResponseSchema, z.string()]),
        },
      },
    },
    async (request, reply) => {
      const actor = requirePermittedActor(request, Permission.REPORTS_VIEW);
      const { venueId, days, format } = request.query;

      const report = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venue = await resolveVenueForTenant(client, venueId);
        const sinceDate = new Date(Date.now() - days * 86_400_000).toISOString();

        const [
          billAgg,
          payAgg,
          refAgg,
          compAgg,
          ordAgg,
          kdsAgg,
          reqAgg,
          turnsAgg,
          mixRes,
          dailyRes,
          topItemsRes,
          revAgg,
          engAgg,
        ] = await Promise.all([
          client.query<{
            gross_sales: string;
            discounts: string;
            tips: string;
            closed_bills: string;
            abandoned_bills: string;
          }>(
            `SELECT COALESCE(SUM(total_minor), 0)::text AS gross_sales,
                    COALESCE(SUM(discount_minor), 0)::text AS discounts,
                    COALESCE(SUM(tip_minor), 0)::text AS tips,
                    COUNT(*) FILTER (WHERE status = 'paid')::text AS closed_bills,
                    COUNT(*) FILTER (WHERE status = 'void')::text AS abandoned_bills
             FROM bills
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ captured_rev: string }>(
            `SELECT COALESCE(SUM(amount_minor), 0)::text AS captured_rev
             FROM payments
             WHERE venue_id = $1 AND status IN ('captured', 'partially_refunded') AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ refunds_total: string }>(
            `SELECT COALESCE(SUM(r.amount_minor), 0)::text AS refunds_total
             FROM refunds r
             JOIN payments p ON p.id = r.payment_id
             WHERE p.venue_id = $1 AND r.status = 'succeeded' AND r.created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ comps_total: string; walkout_loss: string }>(
            `SELECT COALESCE(SUM(ba.amount_minor) FILTER (WHERE ba.kind = 'comp'), 0)::text AS comps_total,
                    COALESCE(SUM(ba.amount_minor) FILTER (WHERE ba.kind = 'walkout'), 0)::text AS walkout_loss
             FROM bill_adjustments ba
             JOIN bills b ON b.id = ba.bill_id
             WHERE b.venue_id = $1 AND ba.created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ orders_count: string; avg_accept_s: string | null }>(
            `SELECT COUNT(*) FILTER (WHERE status NOT IN ('cancelled', 'rejected'))::text AS orders_count,
                    ROUND(AVG(EXTRACT(EPOCH FROM (confirmed_at - placed_at))) FILTER (WHERE confirmed_at IS NOT NULL))::text AS avg_accept_s
             FROM orders
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ avg_ticket_s: string | null }>(
            `SELECT ROUND(AVG(EXTRACT(EPOCH FROM (ready_at - fired_at))) FILTER (WHERE ready_at IS NOT NULL AND fired_at IS NOT NULL))::text AS avg_ticket_s
             FROM order_items
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ avg_waiter_s: string | null }>(
            `SELECT ROUND(AVG(EXTRACT(EPOCH FROM (acknowledged_at - created_at))) FILTER (WHERE acknowledged_at IS NOT NULL))::text AS avg_waiter_s
             FROM service_requests
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ turns_count: string; abandoned_sessions: string }>(
            `SELECT COUNT(*) FILTER (WHERE status = 'closed')::text AS turns_count,
                    COUNT(*) FILTER (WHERE status = 'abandoned')::text AS abandoned_sessions
             FROM table_sessions
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ method: string; cnt: string; total_minor: string }>(
            `SELECT method, COUNT(*)::text AS cnt, COALESCE(SUM(amount_minor), 0)::text AS total_minor
             FROM payments
             WHERE venue_id = $1 AND status IN ('captured', 'partially_refunded') AND created_at >= $2::timestamptz
             GROUP BY method
             ORDER BY COALESCE(SUM(amount_minor), 0) DESC`,
            [venue.id, sinceDate],
          ),
          client.query<{ day: string; orders_count: string; rev: string }>(
            `SELECT TO_CHAR(placed_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day,
                    COUNT(*)::text AS orders_count,
                    COALESCE(SUM(subtotal_minor), 0)::text AS rev
             FROM orders
             WHERE venue_id = $1 AND status NOT IN ('cancelled', 'rejected') AND created_at >= $2::timestamptz
             GROUP BY 1
             ORDER BY 1 DESC
             LIMIT 31`,
            [venue.id, sinceDate, venue.timezone],
          ),
          client.query<{
            item_id: string;
            name_snapshot: string;
            qty_sold: string;
            rev: string;
          }>(
            `SELECT item_id::text, MAX(name_snapshot) AS name_snapshot, SUM(qty)::text AS qty_sold, COALESCE(SUM(line_total_minor), 0)::text AS rev
             FROM order_items
             WHERE venue_id = $1 AND voided_at IS NULL AND created_at >= $2::timestamptz
             GROUP BY item_id
             ORDER BY SUM(qty) DESC, COALESCE(SUM(line_total_minor), 0) DESC
             LIMIT 15`,
            [venue.id, sinceDate],
          ),
          client.query<{ cnt: string; avg_r: string | null; urgent_cnt: string }>(
            `SELECT COUNT(*)::text AS cnt,
                    ROUND(AVG(rating)::numeric, 2)::text AS avg_r,
                    COUNT(*) FILTER (WHERE rating <= 3)::text AS urgent_cnt
             FROM reviews
             WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
            [venue.id, sinceDate],
          ),
          client.query<{ loyalty_accounts: string; redemptions: string; game_rooms: string }>(
            `SELECT (SELECT COUNT(*) FROM loyalty_accounts WHERE tenant_id = $2)::text AS loyalty_accounts,
                    (SELECT COUNT(*) FROM redemptions WHERE tenant_id = $2 AND created_at >= $3::timestamptz)::text AS redemptions,
                    (SELECT COUNT(*) FROM game_rooms WHERE venue_id = $1 AND created_at >= $3::timestamptz)::text AS game_rooms`,
            [venue.id, actor.tenantId, sinceDate],
          ),
        ]);

        const billRow = requireFirstRow(billAgg.rows, 'Report aggregation failed');
        const payRow = requireFirstRow(payAgg.rows, 'Report aggregation failed');
        const refRow = requireFirstRow(refAgg.rows, 'Report aggregation failed');
        const compRow = requireFirstRow(compAgg.rows, 'Report aggregation failed');
        const ordRow = requireFirstRow(ordAgg.rows, 'Report aggregation failed');
        const kdsRow = requireFirstRow(kdsAgg.rows, 'Report aggregation failed');
        const reqRow = requireFirstRow(reqAgg.rows, 'Report aggregation failed');
        const turnsRow = requireFirstRow(turnsAgg.rows, 'Report aggregation failed');
        const revRow = requireFirstRow(revAgg.rows, 'Report aggregation failed');
        const engRow = requireFirstRow(engAgg.rows, 'Report aggregation failed');

        const grossSalesMinor = Number(billRow.gross_sales);
        const closedBillsCount = Number(billRow.closed_bills);

        const result = {
          venueId: venue.id,
          currency: venue.currency,
          windowDays: days,
          generatedAt: new Date().toISOString(),
          summary: {
            grossSalesMinor,
            capturedRevenueMinor: Number(payRow.captured_rev),
            tipsMinor: Number(billRow.tips),
            discountsMinor: Number(billRow.discounts),
            refundsMinor: Number(refRow.refunds_total),
            compsMinor: Number(compRow.comps_total),
            ordersCount: Number(ordRow.orders_count),
            closedBillsCount,
            avgCheckMinor: closedBillsCount > 0 ? Math.round(grossSalesMinor / closedBillsCount) : 0,
            abandonedBillsCount: Number(turnsRow.abandoned_sessions),
            abandonedSessionsCount: Number(turnsRow.abandoned_sessions),
            walkoutLossMinor: Number(compRow.walkout_loss),
            tableTurnsCount: Number(turnsRow.turns_count),
          },
          paymentMix: mixRes.rows.map((m) => ({
            method: m.method,
            count: Number(m.cnt),
            totalMinor: Number(m.total_minor),
          })),
          dailySales: dailyRes.rows.map((d) => ({
            day: d.day,
            ordersCount: Number(d.orders_count),
            revenueMinor: Number(d.rev),
          })),
          topItems: topItemsRes.rows.map((it) => ({
            itemId: it.item_id,
            name: it.name_snapshot,
            qtySold: Number(it.qty_sold),
            revenueMinor: Number(it.rev),
          })),
          speedOfService: {
            avgAcceptSeconds: parseNullableNum(ordRow.avg_accept_s),
            avgTicketSeconds: parseNullableNum(kdsRow.avg_ticket_s),
            avgWaiterAckSeconds: parseNullableNum(reqRow.avg_waiter_s),
          },
          reviews: {
            count: Number(revRow.cnt),
            avgRating: parseNullableNum(revRow.avg_r),
            urgentCount: Number(revRow.urgent_cnt),
          },
          engagement: {
            loyaltyAccountsCount: Number(engRow.loyalty_accounts),
            redemptionsCount: Number(engRow.redemptions),
            gameRoomsCount: Number(engRow.game_rooms),
          },
        };

        if (format === 'csv') {
          await insertAudit(client, actor, request, {
            action: 'report.export',
            entity: 'venue',
            entityId: venue.id,
            after: { format: 'csv', days },
          });
        }

        return result;
      });

      if (format === 'csv') {
        const lines: string[] = [
          'section,key,count,amount_minor,currency',
          `summary,gross_sales,${report.summary.ordersCount},${report.summary.grossSalesMinor},${escapeCsvCell(report.currency)}`,
          `summary,captured_revenue,${report.summary.closedBillsCount},${report.summary.capturedRevenueMinor},${escapeCsvCell(report.currency)}`,
          `summary,tips,${report.summary.closedBillsCount},${report.summary.tipsMinor},${escapeCsvCell(report.currency)}`,
          `summary,discounts,${report.summary.closedBillsCount},${report.summary.discountsMinor},${escapeCsvCell(report.currency)}`,
          `summary,refunds,0,${report.summary.refundsMinor},${escapeCsvCell(report.currency)}`,
          `summary,comps,0,${report.summary.compsMinor},${escapeCsvCell(report.currency)}`,
          `summary,walkout_loss,${report.summary.abandonedSessionsCount},${report.summary.walkoutLossMinor},${escapeCsvCell(report.currency)}`,
          ...report.paymentMix.map(
            (m) => `payment_mix,${escapeCsvCell(m.method)},${m.count},${m.totalMinor},${escapeCsvCell(report.currency)}`,
          ),
          ...report.dailySales.map(
            (d) => `daily_sales,${escapeCsvCell(d.day)},${d.ordersCount},${d.revenueMinor},${escapeCsvCell(report.currency)}`,
          ),
          ...report.topItems.map(
            (i) => `top_items,${escapeCsvCell(i.name)},${i.qtySold},${i.revenueMinor},${escapeCsvCell(report.currency)}`,
          ),
        ];
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', 'attachment; filename="tableflow-report.csv"')
          .send(lines.join('\n'));
      }

      return report;
    },
  );
}
