import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AdminRoutingRuleCreateSchema,
  AdminStationCreateSchema,
  AppError,
  deriveOrderStatusFromItems,
  ErrorCode,
  KdsTicketViewSchema,
  KdsTicketsQuerySchema,
  OrderItemStatusSchema,
  OrderStatusSchema,
  Permission,
  transitionOrderItem,
  UuidSchema,
  uuidv7,
  type EventType,
  type KdsTicketView,
  type OrderItemEvent,
  type OrderItemStatus,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';

async function resolveVenueId(
  client: pg.PoolClient,
  actorVenueId: string | null,
  requestedVenueId: string | undefined,
): Promise<string> {
  if (actorVenueId !== null && requestedVenueId !== undefined && actorVenueId !== requestedVenueId) {
    throw new AppError({
      code: ErrorCode.AUTH_FORBIDDEN,
      httpStatus: 403,
      message: 'Forbidden venue scope',
    });
  }
  const target = requestedVenueId ?? actorVenueId;
  if (target !== null) {
    return target;
  }
  const vRes = await client.query<{ id: string }>(
    `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
  );
  const first = vRes.rows[0]?.id;
  if (first === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Venue not found',
    });
  }
  return first;
}

interface KdsTransitionSpec {
  readonly event: OrderItemEvent;
  readonly itemOutboxType: Extract<
    EventType,
    'order.item.preparing' | 'order.item.ready' | 'order.item.served'
  >;
  readonly ticketOutboxType: Extract<
    EventType,
    'kds.ticket.updated' | 'kds.ticket.bumped' | 'kds.ticket.recalled'
  >;
  readonly timestampUpdateSql: string;
}

const KDS_TRANSITIONS: Readonly<
  Record<'start_preparing' | 'bump' | 'recall' | 'serve', KdsTransitionSpec>
> = {
  start_preparing: {
    event: { type: 'START_PREPARING' },
    itemOutboxType: 'order.item.preparing',
    ticketOutboxType: 'kds.ticket.updated',
    timestampUpdateSql: 'updated_at = NOW()',
  },
  bump: {
    event: { type: 'BUMP_READY' },
    itemOutboxType: 'order.item.ready',
    ticketOutboxType: 'kds.ticket.bumped',
    timestampUpdateSql: 'ready_at = NOW(), updated_at = NOW()',
  },
  recall: {
    event: { type: 'RECALL' },
    itemOutboxType: 'order.item.preparing',
    ticketOutboxType: 'kds.ticket.recalled',
    timestampUpdateSql: 'ready_at = NULL, updated_at = NOW()',
  },
  serve: {
    event: { type: 'MARK_SERVED' },
    itemOutboxType: 'order.item.served',
    ticketOutboxType: 'kds.ticket.updated',
    timestampUpdateSql: 'served_at = NOW(), updated_at = NOW()',
  },
};

export function registerKdsRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/admin/stations',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'List kitchen stations and thresholds for a venue',
        querystring: z.object({ venueId: UuidSchema.optional() }),
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueId(client, actor.venueId, request.query.venueId);
        const [stationsRes, settingsRes] = await Promise.all([
          client.query<{
            id: string;
            name: string;
            color: string;
            sort: number;
            print_target: string | null;
          }>(
            `SELECT id, name, color, sort, print_target FROM stations WHERE venue_id = $1 ORDER BY sort ASC, name ASC`,
            [venueId],
          ),
          client.query<{ kds_thresholds: Record<string, unknown> }>(
            `SELECT kds_thresholds FROM venue_settings WHERE venue_id = $1 LIMIT 1`,
            [venueId],
          ),
        ]);
        return {
          venueId,
          stations: stationsRes.rows,
          kdsThresholds: settingsRes.rows[0]?.kds_thresholds ?? {
            warnPct: 50,
            urgentPct: 100,
            chimeOverPct: 125,
          },
        };
      });
    },
  );

  typed.post(
    '/v1/admin/stations',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'Create a kitchen prep station',
        body: AdminStationCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      const id = uuidv7();
      const b = request.body;
      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO stations (id, tenant_id, venue_id, name, color, sort, print_target)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, actor.tenantId, b.venueId, b.name, b.color, b.sort, b.printTarget ?? null],
        );
      });
      return reply.code(201).send({ id });
    },
  );

  typed.delete(
    '/v1/admin/stations/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'Delete a kitchen prep station',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ deleted: z.literal(true) }) },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query(`DELETE FROM stations WHERE id = $1`, [request.params.id]);
        if ((res.rowCount ?? 0) === 0) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Station not found' });
        }
      });
      return { deleted: true as const };
    },
  );

  typed.get(
    '/v1/admin/routing-rules',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'List station routing rules ordered by priority',
        querystring: z.object({ venueId: UuidSchema.optional() }),
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueId(client, actor.venueId, request.query.venueId);
        const res = await client.query<{
          id: string;
          station_id: string;
          priority: number;
          match: Record<string, unknown>;
        }>(
          `SELECT id, station_id, priority, match FROM routing_rules WHERE venue_id = $1 ORDER BY priority ASC`,
          [venueId],
        );
        return { venueId, rules: res.rows };
      });
    },
  );

  typed.post(
    '/v1/admin/routing-rules',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'Create a station routing rule',
        body: AdminRoutingRuleCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      const id = uuidv7();
      const b = request.body;
      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO routing_rules (id, tenant_id, venue_id, station_id, priority, match)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [id, actor.tenantId, b.venueId, b.stationId, b.priority, JSON.stringify(b.match)],
        );
      });
      return reply.code(201).send({ id });
    },
  );

  typed.delete(
    '/v1/admin/routing-rules/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['kds-admin'],
        summary: 'Delete a station routing rule',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ deleted: z.literal(true) }) },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query(`DELETE FROM routing_rules WHERE id = $1`, [request.params.id]);
        if ((res.rowCount ?? 0) === 0) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Routing rule not found' });
        }
      });
      return { deleted: true as const };
    },
  );

  typed.get(
    '/v1/kds/tickets',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['kds'],
        summary: 'Get active kitchen tickets filtered by station or Expo all-station view',
        querystring: KdsTicketsQuerySchema,
        response: { 200: z.object({ tickets: z.array(KdsTicketViewSchema) }) },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }

      const deviceScopedStation =
        actor.kind === 'device' && actor.deviceKind === 'kds' && actor.stationId !== null
          ? actor.stationId
          : null;
      if (
        deviceScopedStation !== null &&
        request.query.stationId !== undefined &&
        request.query.stationId !== deviceScopedStation
      ) {
        throw new AppError({
          code: ErrorCode.AUTH_FORBIDDEN,
          httpStatus: 403,
          message: 'KDS device is restricted to its assigned station',
        });
      }

      const effectiveStationId =
        request.query.expo === true && deviceScopedStation === null
          ? null
          : (deviceScopedStation ?? request.query.stationId ?? null);
      const allowedStatuses =
        request.query.includeReady === true
          ? ['fired', 'preparing', 'ready']
          : ['fired', 'preparing'];

      const tickets = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueId(client, actor.venueId, request.query.venueId);
        const rowsRes = await client.query<{
          id: string;
          order_id: string;
          item_id: string;
          name_snapshot: string;
          variant_name: string | null;
          qty: number;
          status: OrderItemStatus;
          station_id: string | null;
          station_name: string | null;
          course: number;
          prep_target_s: number;
          fired_at: Date | null;
          ready_at: Date | null;
          notes: string | null;
          allergen_snapshot: string[];
          order_number: string;
          round_no: number;
          order_status: KdsTicketView['orderStatus'];
          table_code: string;
          table_label: string;
        }>(
          `SELECT oi.id, oi.order_id, oi.item_id, oi.name_snapshot, oi.variant_name,
                  oi.qty, oi.status, oi.station_id, st.name AS station_name,
                  oi.course, oi.prep_target_s, oi.fired_at, oi.ready_at,
                  oi.notes, oi.allergen_snapshot,
                  o.number AS order_number, o.round_no, o.status AS order_status,
                  t.code AS table_code, t.label AS table_label
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           JOIN table_sessions ts ON ts.id = o.session_id
           JOIN tables t ON t.id = ts.table_id
           LEFT JOIN stations st ON st.id = oi.station_id
           WHERE oi.venue_id = $1
             AND oi.status = ANY($2::text[])
             AND ($3::uuid IS NULL OR oi.station_id = $3)
           ORDER BY oi.fired_at ASC NULLS LAST, oi.course ASC, oi.id ASC`,
          [venueId, allowedStatuses, effectiveStationId],
        );

        if (rowsRes.rows.length === 0) {
          return [];
        }

        const oiIds = rowsRes.rows.map((r) => r.id);
        const modsRes = await client.query<{ order_item_id: string; name_snapshot: string }>(
          `SELECT order_item_id, name_snapshot FROM order_item_modifiers WHERE order_item_id = ANY($1::uuid[])`,
          [oiIds],
        );
        const modsByOi = new Map<string, string[]>();
        for (const m of modsRes.rows) {
          const arr = modsByOi.get(m.order_item_id) ?? [];
          arr.push(m.name_snapshot);
          modsByOi.set(m.order_item_id, arr);
        }

        const ticketMap = new Map<
          string,
          {
            orderId: string;
            orderNumber: string;
            roundNo: number;
            tableCode: string;
            tableLabel: string;
            orderStatus: KdsTicketView['orderStatus'];
            earliestFiredAt: string | null;
            allergens: Set<string>;
            items: KdsTicketView['items'];
          }
        >();

        for (const r of rowsRes.rows) {
          const firedIso = r.fired_at?.toISOString() ?? null;
          let entry = ticketMap.get(r.order_id);
          if (entry === undefined) {
            entry = {
              orderId: r.order_id,
              orderNumber: r.order_number,
              roundNo: r.round_no,
              tableCode: r.table_code,
              tableLabel: r.table_label,
              orderStatus: r.order_status,
              earliestFiredAt: firedIso,
              allergens: new Set<string>(),
              items: [],
            };
            ticketMap.set(r.order_id, entry);
          } else if (
            firedIso !== null &&
            (entry.earliestFiredAt === null || firedIso < entry.earliestFiredAt)
          ) {
            entry.earliestFiredAt = firedIso;
          }

          for (const alg of r.allergen_snapshot) {
            entry.allergens.add(alg);
          }

          entry.items.push({
            id: r.id,
            orderId: r.order_id,
            itemId: r.item_id,
            name: r.name_snapshot,
            variantName: r.variant_name,
            qty: r.qty,
            status: r.status,
            stationId: r.station_id,
            stationName: r.station_name,
            course: r.course,
            prepTargetS: r.prep_target_s,
            firedAt: firedIso,
            readyAt: r.ready_at?.toISOString() ?? null,
            notes: r.notes,
            allergens: r.allergen_snapshot,
            modifiers: modsByOi.get(r.id) ?? [],
          });
        }

        return [...ticketMap.values()].map((t) => ({
          ...t,
          allergens: [...t.allergens].sort(),
        }));
      });

      return { tickets };
    },
  );

  const registerTransitionRoute = (
    pathSuffix: 'start-preparing' | 'bump' | 'recall' | 'serve',
    requiredPerm: Permission,
    specKey: keyof typeof KDS_TRANSITIONS,
    summary: string,
  ) => {
    const spec = KDS_TRANSITIONS[specKey];
    typed.post(
      `/v1/kds/items/:id/${pathSuffix}`,
      {
        config: { auth: { kind: 'staff_or_device', permissions: [requiredPerm] } },
        schema: {
          tags: ['kds'],
          summary,
          params: z.object({ id: UuidSchema }),
          response: {
            200: z.object({
              orderItemId: UuidSchema,
              status: OrderItemStatusSchema,
              orderId: UuidSchema,
              orderStatus: OrderStatusSchema,
            }),
          },
        },
      },
      async (request) => {
        const actor = request.actor;
        if (actor === undefined) {
          throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
        }

        return withTenantDb(pool, actor.tenantId, async (client) => {
          const oiRes = await client.query<{
            id: string;
            venue_id: string;
            order_id: string;
            station_id: string | null;
            status: OrderItemStatus;
          }>(
            `SELECT id, venue_id, order_id, station_id, status
             FROM order_items WHERE id = $1 LIMIT 1 FOR UPDATE`,
            [request.params.id],
          );
          const oi = oiRes.rows[0];
          if (oi === undefined) {
            throw new AppError({
              code: ErrorCode.RESOURCE_NOT_FOUND,
              httpStatus: 404,
              message: 'Order item not found',
            });
          }
          if (actor.venueId !== null && oi.venue_id !== actor.venueId) {
            throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
          }
          if (
            actor.kind === 'device' &&
            actor.deviceKind === 'kds' &&
            actor.stationId !== null &&
            oi.station_id !== actor.stationId
          ) {
            throw new AppError({
              code: ErrorCode.AUTH_FORBIDDEN,
              httpStatus: 403,
              message: 'KDS device cannot modify items for a different station',
            });
          }

          const trans = transitionOrderItem(oi.status, spec.event);
          if (!trans.ok) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: trans.error.reason,
            });
          }

          const orderRes = await client.query<{
            id: string;
            session_id: string;
            status: z.infer<typeof OrderStatusSchema>;
          }>(
            `SELECT id, session_id, status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE`,
            [oi.order_id],
          );
          const order = orderRes.rows[0];
          if (order === undefined) {
            throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
          }

          await client.query(
            `UPDATE order_items SET status = $2, ${spec.timestampUpdateSql} WHERE id = $1`,
            [oi.id, trans.state],
          );

          const siblingRes = await client.query<{ status: OrderItemStatus }>(
            `SELECT status FROM order_items WHERE order_id = $1`,
            [order.id],
          );
          const nextOrderStatus = deriveOrderStatusFromItems(
            order.status,
            siblingRes.rows.map((r) => r.status),
          );

          if (nextOrderStatus !== order.status) {
            await client.query(
              `UPDATE orders SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1`,
              [order.id, nextOrderStatus],
            );
            const stPayload = JSON.stringify({
              orderId: order.id,
              from: order.status,
              to: nextOrderStatus,
            });
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
                 ($1, $2, $3, $4, 'order.status_changed', $5::jsonb),
                 ($6, $2, $3, $7, 'order.status_changed', $5::jsonb)`,
              [
                uuidv7(),
                actor.tenantId,
                oi.venue_id,
                `session:${order.session_id}`,
                stPayload,
                uuidv7(),
                `venue:${oi.venue_id}:orders`,
              ],
            );
          }

          const actorUuid = actor.kind === 'staff' ? actor.userId : actor.deviceId;
          await client.query(
            `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
            [
              uuidv7(),
              actor.tenantId,
              order.id,
              actorUuid,
              actor.kind,
              spec.itemOutboxType,
              oi.status,
              trans.state,
              JSON.stringify({ orderItemId: oi.id, stationId: oi.station_id }),
            ],
          );

          const itemEvPayload = JSON.stringify({ orderId: order.id, orderItemId: oi.id });
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
               ($1, $2, $3, $4, $5, $6::jsonb),
               ($7, $2, $3, $8, $5, $6::jsonb)`,
            [
              uuidv7(),
              actor.tenantId,
              oi.venue_id,
              `session:${order.session_id}`,
              spec.itemOutboxType,
              itemEvPayload,
              uuidv7(),
              `venue:${oi.venue_id}:orders`,
            ],
          );

          if (oi.station_id !== null) {
            const ticketPayload =
              spec.ticketOutboxType === 'kds.ticket.updated'
                ? JSON.stringify({ orderId: order.id, stationId: oi.station_id })
                : JSON.stringify({
                    orderId: order.id,
                    orderItemId: oi.id,
                    stationId: oi.station_id,
                  });
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
                 ($1, $2, $3, $4, $5, $6::jsonb),
                 ($7, $2, $3, $8, $5, $6::jsonb)`,
              [
                uuidv7(),
                actor.tenantId,
                oi.venue_id,
                `venue:${oi.venue_id}:station:${oi.station_id}`,
                spec.ticketOutboxType,
                ticketPayload,
                uuidv7(),
                `venue:${oi.venue_id}:expo`,
              ],
            );
          }

          return {
            orderItemId: oi.id,
            status: trans.state,
            orderId: order.id,
            orderStatus: nextOrderStatus,
          };
        });
      },
    );
  };

  registerTransitionRoute(
    'start-preparing',
    Permission.ITEM_BUMP,
    'start_preparing',
    'Start preparing a fired order item on KDS',
  );
  registerTransitionRoute('bump', Permission.ITEM_BUMP, 'bump', 'Bump KDS item to ready');
  registerTransitionRoute(
    'recall',
    Permission.ITEM_BUMP,
    'recall',
    'Recall a ready item back to preparing',
  );
  registerTransitionRoute(
    'serve',
    Permission.ITEM_SERVE,
    'serve',
    'Mark a ready dish as served at table',
  );
}
