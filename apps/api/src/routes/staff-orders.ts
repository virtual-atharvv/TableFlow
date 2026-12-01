import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  computeLineTaxBreakdown,
  computeUnitPriceWithModifiers,
  deriveOrderStatusFromItems,
  ErrorCode,
  evaluateStationRouting,
  formatOrderNumber,
  hasPermission,
  OrderFireCourseSchema,
  OrderItemStatusSchema,
  OrderItemVoidSchema,
  OrderStatusSchema,
  Permission,
  resolveTranslation,
  SessionAbandonSchema,
  SessionTableNoteSchema,
  StaffAssistedOrderCreateSchema,
  StaffOrderConfirmSchema,
  StaffOrderRejectSchema,
  StaffOrdersQuerySchema,
  StaffOrderViewSchema,
  TableMergeSchema,
  TableSessionStatusSchema,
  TableSplitSchema,
  TableStatusSchema,
  TableStatusUpdateSchema,
  TableTransferSchema,
  transitionOrder,
  transitionOrderItem,
  transitionTableSession,
  UuidSchema,
  uuidv7,
  validateModifierSelections,
  type AttachedModifierGroup,
  type OrderItemStatus,
  type RoutingRuleMatch,
  type RoutingRuleSpec,
  type StaffOrderView,
  type TableStatus,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { createStationPrinterAdapter, type PrinterAdapter } from '../lib/printer.js';
import { requireActor, requireStaff } from '../plugins/auth.js';
import { syncAndLoadBill } from './billing-sync.js';

function generateFourCharCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = randomBytes(4);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length] ?? 'A').join('');
}

async function resolveVenueScope(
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
      message: 'No venue configured',
    });
  }
  return first;
}

export async function firePendingOrderItems(
  client: pg.PoolClient,
  params: {
    readonly tenantId: string;
    readonly venueId: string;
    readonly sessionId: string;
    readonly orderId: string;
    readonly holdCourses?: ReadonlyArray<number> | undefined;
    readonly onlyCourse?: number | undefined;
    readonly stationOverrides?: ReadonlyArray<{ orderItemId: string; stationId: string }> | undefined;
    readonly printerAdapter?: PrinterAdapter | undefined;
  },
): Promise<{
  readonly firedItemCount: number;
  readonly stationIds: readonly string[];
}> {
  const overrideMap = new Map(
    (params.stationOverrides ?? []).map((o) => [o.orderItemId, o.stationId]),
  );
  const holdSet = new Set(params.holdCourses ?? []);

  const [rulesRes, stationsRes, oiRes] = await Promise.all([
    client.query<{ id: string; match: RoutingRuleMatch; station_id: string; priority: number }>(
      `SELECT id, match, station_id, priority FROM routing_rules WHERE venue_id = $1 ORDER BY priority ASC`,
      [params.venueId],
    ),
    client.query<{ id: string; name: string; print_target: string | null }>(
      `SELECT id, name, print_target FROM stations WHERE venue_id = $1 ORDER BY sort ASC`,
      [params.venueId],
    ),
    client.query<{
      id: string;
      item_id: string;
      category_id: string;
      course: number;
      qty: number;
      name_snapshot: string;
      notes: string | null;
      badges: string[];
      default_station_id: string | null;
      status: string;
    }>(
      `SELECT oi.id, oi.item_id, mi.category_id, oi.course, oi.qty, oi.name_snapshot, oi.notes, mi.badges,
              COALESCE(oi.station_id, mi.station_id) AS default_station_id, oi.status
       FROM order_items oi
       JOIN menu_items mi ON mi.id = oi.item_id
       WHERE oi.order_id = $1
       ORDER BY oi.created_at ASC, oi.id ASC`,
      [params.orderId],
    ),
  ]);

  const expoStation =
    stationsRes.rows.find((s) => s.name.toLowerCase() === 'expo') ?? stationsRes.rows[0] ?? null;
  const stationById = new Map(stationsRes.rows.map((s) => [s.id, s]));
  const rules: RoutingRuleSpec[] = rulesRes.rows.map((r) => ({
    id: r.id,
    stationId: r.station_id,
    priority: r.priority,
    match: r.match,
  }));

  const firedStations = new Set<string>();
  const stationPrintItems = new Map<
    string,
    Array<{ name: string; qty: number; course: number; notes: string | null }>
  >();
  let firedItemCount = 0;

  for (const oi of oiRes.rows) {
    if (oi.status !== 'pending') {
      continue;
    }
    if (params.onlyCourse !== undefined && oi.course !== params.onlyCourse) {
      continue;
    }
    if (params.onlyCourse === undefined && holdSet.has(oi.course)) {
      continue;
    }
    const itemTrans = transitionOrderItem('pending', { type: 'FIRE' });
    if (!itemTrans.ok) {
      continue;
    }
    const resolvedStationId =
      overrideMap.get(oi.id) ??
      evaluateStationRouting(
        {
          itemId: oi.item_id,
          categoryId: oi.category_id,
          course: oi.course,
          badges: oi.badges,
          itemStationId: oi.default_station_id,
        },
        rules,
        expoStation?.id ?? null,
      );

    await client.query(
      `UPDATE order_items
       SET status = $2, station_id = $3, fired_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [oi.id, itemTrans.state, resolvedStationId],
    );
    firedItemCount += 1;

    if (resolvedStationId !== null) {
      firedStations.add(resolvedStationId);
      const list = stationPrintItems.get(resolvedStationId) ?? [];
      list.push({
        name: oi.name_snapshot,
        qty: oi.qty,
        course: oi.course,
        notes: oi.notes,
      });
      stationPrintItems.set(resolvedStationId, list);

      const firedPayload = JSON.stringify({
        orderId: params.orderId,
        orderItemId: oi.id,
        stationId: resolvedStationId,
      });
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
           ($1, $2, $3, $4, 'order.item.fired', $5::jsonb),
           ($6, $2, $3, $7, 'order.item.fired', $5::jsonb)`,
        [
          uuidv7(),
          params.tenantId,
          params.venueId,
          `session:${params.sessionId}`,
          firedPayload,
          uuidv7(),
          `venue:${params.venueId}:orders`,
        ],
      );
    }
  }

  const tableNoteRes = await client.query<{ table_note: string | null }>(
    `SELECT table_note FROM table_sessions WHERE id = $1 LIMIT 1`,
    [params.sessionId],
  );
  const tableNote = tableNoteRes.rows[0]?.table_note ?? null;

  for (const stId of firedStations) {
    const kdsPayload = JSON.stringify({ orderId: params.orderId, stationId: stId, tableNote });
    await client.query(
      `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
         ($1, $2, $3, $4, 'kds.ticket.created', $5::jsonb),
         ($6, $2, $3, $7, 'kds.ticket.created', $5::jsonb)`,
      [
        uuidv7(),
        params.tenantId,
        params.venueId,
        `venue:${params.venueId}:station:${stId}`,
        kdsPayload,
        uuidv7(),
        `venue:${params.venueId}:expo`,
      ],
    );
  }

  if (firedStations.size > 0) {
    const stationsToPrint = Array.from(stationPrintItems.entries()).filter(([stId]) => {
      const station = stationById.get(stId);
      return params.printerAdapter !== undefined || (station?.print_target ?? null) !== null;
    });
    if (stationsToPrint.length > 0) {
      const orderMetaRes = await client.query<{ number: string; table_label: string }>(
        `SELECT o.number, t.label AS table_label
         FROM orders o
         JOIN table_sessions s ON s.id = o.session_id
         JOIN tables t ON t.id = s.table_id
         WHERE o.id = $1 LIMIT 1`,
        [params.orderId],
      );
      const orderNumber = orderMetaRes.rows[0]?.number ?? params.orderId.slice(-6);
      const tableLabel = orderMetaRes.rows[0]?.table_label ?? 'Table';
      const printedAt = new Date();
      const printJobs = stationsToPrint.map(([stId, items]) => {
        const station = stationById.get(stId);
        const adapter = createStationPrinterAdapter(station?.print_target, params.printerAdapter);
        return adapter
          .printTicket({
            orderId: params.orderId,
            orderNumber,
            stationId: stId,
            stationName: station?.name ?? 'Station',
            tableLabel,
            items,
            printedAt,
          })
          .catch(() => undefined);
      });
      await Promise.allSettled(printJobs);
    }
  }

  return {
    firedItemCount,
    stationIds: [...firedStations],
  };
}

async function confirmAndFireOrder(
  client: pg.PoolClient,
  params: {
    readonly tenantId: string;
    readonly venueId: string;
    readonly sessionId: string;
    readonly orderId: string;
    readonly actorUserId: string | null;
    readonly ip: string;
    readonly holdCourses?: ReadonlyArray<number> | undefined;
    readonly stationOverrides?: ReadonlyArray<{ orderItemId: string; stationId: string }> | undefined;
    readonly printerAdapter?: PrinterAdapter | undefined;
  },
): Promise<{
  readonly status: 'confirmed' | 'in_progress';
  readonly firedItemCount: number;
  readonly stationIds: readonly string[];
}> {
  const { firedItemCount, stationIds } = await firePendingOrderItems(client, params);

  let finalOrderStatus: 'confirmed' | 'in_progress' = 'confirmed';
  if (firedItemCount > 0) {
    const fireTrans = transitionOrder('confirmed', { type: 'ITEMS_FIRED' });
    if (fireTrans.ok && fireTrans.state === 'in_progress') {
      finalOrderStatus = 'in_progress';
    }
  }

  await client.query(
    `UPDATE orders SET
       status = $2,
       confirmed_at = NOW(),
       confirmed_by_user_id = $3,
       version = version + 1,
       updated_at = NOW()
     WHERE id = $1`,
    [params.orderId, finalOrderStatus, params.actorUserId],
  );

  await client.query(
    `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
     VALUES
       ($1, $2, $3, $4, 'staff', 'order.confirmed', 'submitted', 'confirmed', '{}'::jsonb),
       ($5, $2, $3, $4, 'staff', 'order.status_changed', 'confirmed', $6, $7::jsonb)`,
    [
      uuidv7(),
      params.tenantId,
      params.orderId,
      params.actorUserId,
      uuidv7(),
      finalOrderStatus,
      JSON.stringify({ firedItemCount }),
    ],
  );

  await client.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
     VALUES ($1, $2, $3, 'staff', 'order.confirm', 'order', $4, $5::jsonb, $6)`,
    [
      uuidv7(),
      params.tenantId,
      params.actorUserId,
      params.orderId,
      JSON.stringify({ status: finalOrderStatus, firedItemCount }),
      params.ip,
    ],
  );

  const confirmPayload = JSON.stringify({
    orderId: params.orderId,
    confirmedByUserId: params.actorUserId,
  });
  const statusPayload = JSON.stringify({
    orderId: params.orderId,
    from: 'submitted',
    to: finalOrderStatus,
  });

  await client.query(
    `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
       ($1, $2, $3, $4, 'order.confirmed', $5::jsonb),
       ($6, $2, $3, $7, 'order.confirmed', $5::jsonb),
       ($8, $2, $3, $4, 'order.status_changed', $9::jsonb),
       ($10, $2, $3, $7, 'order.status_changed', $9::jsonb)`,
    [
      uuidv7(),
      params.tenantId,
      params.venueId,
      `session:${params.sessionId}`,
      confirmPayload,
      uuidv7(),
      `venue:${params.venueId}:orders`,
      uuidv7(),
      statusPayload,
      uuidv7(),
    ],
  );

  return {
    status: finalOrderStatus,
    firedItemCount,
    stationIds,
  };
}

export function registerStaffOrderRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  printerAdapter?: PrinterAdapter,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/orders',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'List venue orders for the staff inbox (unconfirmed submitted orders first)',
        querystring: StaffOrdersQuerySchema,
        response: { 200: z.object({ orders: z.array(StaffOrderViewSchema) }) },
      },
    },
    async (request) => {
      const actor = requireActor(request);

      const orders = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueScope(client, actor.venueId, request.query.venueId);

        const ordersRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          table_id: string;
          table_code: string;
          table_label: string;
          number: string;
          round_no: number;
          status: StaffOrderView['status'];
          version: number;
          currency: string;
          placed_at: Date;
          confirmed_at: Date | null;
          rejected_reason: string | null;
        }>(
          `SELECT o.id, o.venue_id, o.session_id, ts.table_id, t.code AS table_code,
                  t.label AS table_label, o.number, o.round_no, o.status, o.version,
                  o.currency, o.placed_at, o.confirmed_at, o.rejected_reason
           FROM orders o
           JOIN table_sessions ts ON ts.id = o.session_id
           JOIN tables t ON t.id = ts.table_id
           WHERE o.venue_id = $1
             AND ($2::text IS NULL OR o.status = $2)
             AND ($3::uuid IS NULL OR ts.table_id = $3)
           ORDER BY CASE WHEN o.status = 'submitted' THEN 0 ELSE 1 END ASC, o.placed_at DESC
           LIMIT 100`,
          [venueId, request.query.status ?? null, request.query.tableId ?? null],
        );

        if (ordersRes.rows.length === 0) {
          return [];
        }

        const orderIds = ordersRes.rows.map((r) => r.id);
        const [itemsRes, stationsRes] = await Promise.all([
          client.query<{
            id: string;
            order_id: string;
            item_id: string;
            name_snapshot: string;
            variant_name: string | null;
            qty: number;
            unit_price_minor: string;
            line_total_minor: string;
            tax_rate_bps: number;
            tax_inclusive: boolean;
            status: OrderItemStatus;
            requires_age_check: boolean;
            allergen_snapshot: string[];
            notes: string | null;
            station_id: string | null;
            course: number;
            fired_at: Date | null;
            void_reason: string | null;
          }>(
            `SELECT id, order_id, item_id, name_snapshot, variant_name, qty,
                    unit_price_minor::text, line_total_minor::text, tax_rate_bps,
                    tax_inclusive, status, requires_age_check, allergen_snapshot,
                    notes, station_id, course, fired_at, void_reason
             FROM order_items
             WHERE order_id = ANY($1::uuid[])
             ORDER BY course ASC, created_at ASC`,
            [orderIds],
          ),
          client.query<{ id: string; name: string }>(
            `SELECT id, name FROM stations WHERE venue_id = $1`,
            [venueId],
          ),
        ]);

        const stationNameById = new Map(stationsRes.rows.map((s) => [s.id, s.name]));
        const oiIds = itemsRes.rows.map((i) => i.id);
        const modsRes =
          oiIds.length > 0
            ? await client.query<{
                order_item_id: string;
                name_snapshot: string;
                price_delta_minor: string;
              }>(
                `SELECT order_item_id, name_snapshot, price_delta_minor::text
                 FROM order_item_modifiers
                 WHERE order_item_id = ANY($1::uuid[])`,
                [oiIds],
              )
            : { rows: [] };

        const modsByOi = new Map<string, Array<{ name: string; priceDeltaMinor: number }>>();
        for (const m of modsRes.rows) {
          const arr = modsByOi.get(m.order_item_id) ?? [];
          arr.push({ name: m.name_snapshot, priceDeltaMinor: Number(m.price_delta_minor) });
          modsByOi.set(m.order_item_id, arr);
        }

        const itemsByOrder = new Map<string, StaffOrderView['items']>();
        for (const oi of itemsRes.rows) {
          const arr = itemsByOrder.get(oi.order_id) ?? [];
          arr.push({
            id: oi.id,
            itemId: oi.item_id,
            name: oi.name_snapshot,
            variantName: oi.variant_name,
            qty: oi.qty,
            unitPriceMinor: Number(oi.unit_price_minor),
            lineTotalMinor: Number(oi.line_total_minor),
            taxRateBps: oi.tax_rate_bps,
            taxInclusive: oi.tax_inclusive,
            status: oi.status,
            requiresAgeCheck: oi.requires_age_check,
            allergens: oi.allergen_snapshot,
            notes: oi.notes,
            modifiers: modsByOi.get(oi.id) ?? [],
            stationId: oi.station_id,
            stationName: oi.station_id !== null ? (stationNameById.get(oi.station_id) ?? null) : null,
            course: oi.course,
            firedAt: oi.fired_at?.toISOString() ?? null,
            voidReason: oi.void_reason,
          });
          itemsByOrder.set(oi.order_id, arr);
        }

        return ordersRes.rows.map((o) => {
          const items = itemsByOrder.get(o.id) ?? [];
          let subtotalMinor = 0;
          let taxMinor = 0;
          let totalMinor = 0;
          for (const it of items) {
            if (it.status === 'voided') {
              continue;
            }
            const b = computeLineTaxBreakdown(it.lineTotalMinor, it.taxRateBps, it.taxInclusive);
            subtotalMinor += b.netMinor;
            taxMinor += b.taxMinor;
            totalMinor += b.grossMinor;
          }
          return {
            id: o.id,
            venueId: o.venue_id,
            sessionId: o.session_id,
            tableId: o.table_id,
            tableCode: o.table_code,
            tableLabel: o.table_label,
            number: o.number,
            roundNo: o.round_no,
            status: o.status,
            version: o.version,
            subtotalMinor,
            taxMinor,
            totalMinor,
            currency: o.currency.trim(),
            placedAt: o.placed_at.toISOString(),
            confirmedAt: o.confirmed_at?.toISOString() ?? null,
            rejectedReason: o.rejected_reason,
            items,
          };
        });
      });

      return { orders };
    },
  );

  typed.post(
    '/v1/orders/:id/confirm',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_CONFIRM] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Confirm a submitted order and fire items to kitchen stations cleanly',
        params: z.object({ id: UuidSchema }),
        body: StaffOrderConfirmSchema,
        response: {
          200: z.object({
            orderId: UuidSchema,
            status: OrderStatusSchema,
            firedItemCount: z.number().int().nonnegative(),
            stationIds: z.array(UuidSchema),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const oRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          status: string;
          version: number;
        }>(
          `SELECT id, venue_id, session_id, status, version
           FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const order = oRes.rows[0];
        if (order === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
        }
        if (actor.venueId !== null && order.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
        }
        if (request.body.expectedVersion !== undefined && order.version !== request.body.expectedVersion) {
          throw new AppError({
            code: ErrorCode.CONFLICT_VERSION_MISMATCH,
            httpStatus: 409,
            message: 'Order was modified concurrently',
            details: { currentVersion: order.version },
          });
        }

        const confirmTrans = transitionOrder(OrderStatusSchema.parse(order.status), {
          type: 'CONFIRM',
        });
        if (!confirmTrans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: confirmTrans.error.reason,
          });
        }

        const fired = await confirmAndFireOrder(client, {
          tenantId: actor.tenantId,
          venueId: order.venue_id,
          sessionId: order.session_id,
          orderId: order.id,
          actorUserId: actor.userId,
          ip: request.ip,
          holdCourses: request.body.holdCourses,
          stationOverrides: request.body.stationOverrides,
          printerAdapter,
        });

        return {
          orderId: order.id,
          status: fired.status,
          firedItemCount: fired.firedItemCount,
          stationIds: [...fired.stationIds],
        };
      });
    },
  );

  typed.post(
    '/v1/orders/:id/courses/fire',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_CONFIRM] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Fire held course items (explicit course or next held course) to kitchen stations',
        params: z.object({ id: UuidSchema }),
        body: OrderFireCourseSchema,
        response: {
          200: z.object({
            orderId: UuidSchema,
            course: z.number().int().positive(),
            status: OrderStatusSchema,
            firedItemCount: z.number().int().nonnegative(),
            stationIds: z.array(UuidSchema),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const oRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          status: string;
        }>(
          `SELECT id, venue_id, session_id, status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const order = oRes.rows[0];
        if (order === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
        }
        if (actor.venueId !== null && order.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
        }
        if (!['confirmed', 'in_progress', 'ready'].includes(order.status)) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `Cannot fire course items on ${order.status} order`,
          });
        }

        let targetCourse = request.body.course;
        if (targetCourse === undefined) {
          const minRes = await client.query<{ min_course: number | null }>(
            `SELECT MIN(course)::int AS min_course FROM order_items WHERE order_id = $1 AND status = 'pending'`,
            [order.id],
          );
          targetCourse = minRes.rows[0]?.min_course ?? undefined;
        }
        if (targetCourse === undefined) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'No held courses pending fire',
          });
        }

        const fired = await firePendingOrderItems(client, {
          tenantId: actor.tenantId,
          venueId: order.venue_id,
          sessionId: order.session_id,
          orderId: order.id,
          onlyCourse: targetCourse,
          printerAdapter,
        });
        if (fired.firedItemCount === 0) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `No pending items found for course ${targetCourse}`,
          });
        }

        const nextStatus = order.status === 'confirmed' ? 'in_progress' : (OrderStatusSchema.parse(order.status));
        if (nextStatus !== order.status) {
          await client.query(
            `UPDATE orders SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1`,
            [order.id, nextStatus],
          );
        }

        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'staff', 'order.course.fired', $5, $6, $7::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            order.id,
            actor.userId,
            order.status,
            nextStatus,
            JSON.stringify({ course: targetCourse, firedItemCount: fired.firedItemCount }),
          ],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'order.course.fire', 'order', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            order.id,
            JSON.stringify({ course: targetCourse, firedItemCount: fired.firedItemCount }),
            request.ip,
          ],
        );

        return {
          orderId: order.id,
          course: targetCourse,
          status: nextStatus,
          firedItemCount: fired.firedItemCount,
          stationIds: [...fired.stationIds],
        };
      });
    },
  );

  typed.post(
    '/v1/orders/:id/reject',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_REJECT] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Reject a submitted order with a clear reason and restore finite stock',
        params: z.object({ id: UuidSchema }),
        body: StaffOrderRejectSchema,
        response: { 200: z.object({ orderId: UuidSchema, status: OrderStatusSchema }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const oRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          status: string;
          version: number;
        }>(
          `SELECT id, venue_id, session_id, status, version
           FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const order = oRes.rows[0];
        if (order === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
        }
        if (
          request.body.expectedVersion !== undefined &&
          order.version !== request.body.expectedVersion
        ) {
          throw new AppError({
            code: ErrorCode.CONFLICT_VERSION_MISMATCH,
            httpStatus: 409,
            message: 'Order was modified concurrently',
          });
        }

        const trans = transitionOrder(OrderStatusSchema.parse(order.status), {
          type: 'REJECT',
          reason: request.body.reason,
        });
        if (!trans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: trans.error.reason,
          });
        }

        const oiRes = await client.query<{ item_id: string; qty: number }>(
          `SELECT item_id, qty FROM order_items WHERE order_id = $1`,
          [order.id],
        );
        for (const oi of oiRes.rows) {
          await client.query(
            `UPDATE menu_items SET stock_count = stock_count + $2, is_available = true, updated_at = NOW()
             WHERE id = $1 AND stock_mode = 'finite'`,
            [oi.item_id, oi.qty],
          );
        }

        await client.query(
          `UPDATE orders SET status = $2, rejected_reason = $3, version = version + 1, updated_at = NOW() WHERE id = $1`,
          [order.id, trans.state, request.body.reason],
        );
        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'staff', 'order.rejected', $5, 'rejected', $6::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            order.id,
            actor.userId,
            order.status,
            JSON.stringify({
              reason: request.body.reason,
              suggestedItemIds: request.body.suggestedItemIds ?? [],
            }),
          ],
        );
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'order.reject', 'order', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            order.id,
            JSON.stringify({ reason: request.body.reason }),
            request.ip,
          ],
        );

        const payload = JSON.stringify({ orderId: order.id, reason: request.body.reason });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'order.rejected', $5::jsonb),
             ($6, $2, $3, $7, 'order.rejected', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            order.venue_id,
            `session:${order.session_id}`,
            payload,
            uuidv7(),
            `venue:${order.venue_id}:orders`,
          ],
        );

        return { orderId: order.id, status: trans.state };
      });
    },
  );

  typed.post(
    '/v1/orders',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_CREATE_ON_BEHALF] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Place a staff-assisted order on behalf of a table (optional auto-fire)',
        body: StaffAssistedOrderCreateSchema,
        response: {
          201: z.object({
            orderId: UuidSchema,
            sessionId: UuidSchema,
            number: z.string(),
            status: OrderStatusSchema,
            firedItemCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      const b = request.body;
      const result = await withTenantDb(pool, actor.tenantId, async (client) => {
        const tableRes = await client.query<{
          id: string;
          venue_id: string;
          status: TableStatus;
          currency: string;
          default_locale: string;
          timezone: string;
          tax_mode: 'inclusive' | 'exclusive';
        }>(
          `SELECT t.id, t.venue_id, t.status, v.currency, v.default_locale, v.timezone,
                  COALESCE(vs.tax_mode, 'exclusive') AS tax_mode
           FROM tables t
           JOIN venues v ON v.id = t.venue_id
           LEFT JOIN venue_settings vs ON vs.venue_id = v.id
           WHERE t.id = $1 LIMIT 1 FOR UPDATE OF t`,
          [b.tableId],
        );
        const tbl = tableRes.rows[0];
        if (tbl === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }
        if (actor.venueId !== null && tbl.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden table venue' });
        }
        if (tbl.status === 'blocked') {
          throw new AppError({ code: ErrorCode.CONFLICT_STATE_TRANSITION, httpStatus: 409, message: 'Table is blocked' });
        }

        const existingSessRes = await client.query<{ id: string; status: string }>(
          `SELECT id, status FROM table_sessions
           WHERE table_id = $1 AND status IN ('open', 'ordering', 'paying') LIMIT 1 FOR UPDATE`,
          [tbl.id],
        );
        let sessionId = existingSessRes.rows[0]?.id;
        if (sessionId === undefined) {
          sessionId = uuidv7();
          await client.query(
            `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status, locale, source)
             VALUES ($1, $2, $3, $4, $5, 'ordering', $6, 'staff')`,
            [sessionId, actor.tenantId, tbl.venue_id, tbl.id, generateFourCharCode(), tbl.default_locale],
          );
          await client.query(`UPDATE tables SET status = 'occupied', updated_at = NOW() WHERE id = $1`, [
            tbl.id,
          ]);
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
            [
              uuidv7(),
              actor.tenantId,
              tbl.venue_id,
              `venue:${tbl.venue_id}:floor`,
              JSON.stringify({ tableId: tbl.id, from: tbl.status, to: 'occupied' }),
            ],
          );
        } else if (existingSessRes.rows[0]?.status === 'open') {
          await client.query(`UPDATE table_sessions SET status = 'ordering', updated_at = NOW() WHERE id = $1`, [
            sessionId,
          ]);
        }

        const itemIds = [...new Set(b.items.map((i) => i.itemId))];
        const [itemsRes, transRes, variantsRes, groupsRes, modsRes, allergensRes, bizDateRes] =
          await Promise.all([
            client.query<{
              id: string;
              base_price_minor: string;
              station_id: string | null;
              prep_time_s: number;
              requires_age_check: boolean;
              is_available: boolean;
              stock_mode: string;
              stock_count: number | null;
              tax_rate_bps: number | null;
              inclusive_override: boolean | null;
            }>(
              `SELECT mi.id, mi.base_price_minor::text, mi.station_id, mi.prep_time_s,
                      mi.requires_age_check, mi.is_available, mi.stock_mode, mi.stock_count,
                      tc.rate_bps AS tax_rate_bps, tc.inclusive_override
               FROM menu_items mi LEFT JOIN tax_classes tc ON tc.id = mi.tax_class_id
               WHERE mi.venue_id = $1 AND mi.deleted_at IS NULL AND mi.id = ANY($2::uuid[])`,
              [tbl.venue_id, itemIds],
            ),
            client.query<{ item_id: string; locale: string; name: string; description: string }>(
              `SELECT item_id, locale, name, description FROM item_translations WHERE item_id = ANY($1::uuid[])`,
              [itemIds],
            ),
            client.query<{
              id: string;
              item_id: string;
              name: string;
              price_delta_minor: string | null;
              absolute_price_minor: string | null;
            }>(
              `SELECT id, item_id, name, price_delta_minor::text, absolute_price_minor::text
               FROM item_variants WHERE item_id = ANY($1::uuid[])`,
              [itemIds],
            ),
            client.query<{
              item_id: string;
              group_id: string;
              name: string;
              min_select: number;
              max_select: number;
              required: boolean;
            }>(
              `SELECT img.item_id, mg.id AS group_id, mg.name, mg.min_select, mg.max_select, mg.required
               FROM item_modifier_groups img JOIN modifier_groups mg ON mg.id = img.group_id
               WHERE img.item_id = ANY($1::uuid[])`,
              [itemIds],
            ),
            client.query<{
              id: string;
              group_id: string;
              name: string;
              price_delta_minor: string;
              is_available: boolean;
            }>(
              `SELECT m.id, m.group_id, m.name, m.price_delta_minor::text, m.is_available
               FROM modifiers m JOIN modifier_groups mg ON mg.id = m.group_id
               WHERE mg.venue_id = $1`,
              [tbl.venue_id],
            ),
            client.query<{ item_id: string; allergen_code: string }>(
              `SELECT item_id, allergen_code FROM item_allergens WHERE item_id = ANY($1::uuid[])`,
              [itemIds],
            ),
            client.query<{ biz_date: string }>(
              `SELECT (NOW() AT TIME ZONE $1)::date::text AS biz_date`,
              [tbl.timezone],
            ),
          ]);

        const itemMap = new Map(itemsRes.rows.map((i) => [i.id, i]));
        const variantMap = new Map(variantsRes.rows.map((v) => [v.id, v]));
        const transMap = new Map<string, Array<{ locale: string; name: string; description: string }>>();
        for (const t of transRes.rows) {
          const arr = transMap.get(t.item_id) ?? [];
          arr.push({ locale: t.locale, name: t.name, description: t.description });
          transMap.set(t.item_id, arr);
        }
        const groupsByItem = new Map<string, AttachedModifierGroup[]>();
        for (const g of groupsRes.rows) {
          const arr = groupsByItem.get(g.item_id) ?? [];
          arr.push({
            id: g.group_id,
            name: g.name,
            minSelect: g.min_select,
            maxSelect: g.max_select,
            required: g.required,
            modifiers: modsRes.rows
              .filter((m) => m.group_id === g.group_id)
              .map((m) => ({
                id: m.id,
                groupId: m.group_id,
                name: m.name,
                priceDeltaMinor: Number(m.price_delta_minor),
                isAvailable: m.is_available,
              })),
          });
          groupsByItem.set(g.item_id, arr);
        }

        const allergenByItem = new Map<string, string[]>();
        for (const a of allergensRes.rows) {
          const arr = allergenByItem.get(a.item_id) ?? [];
          arr.push(a.allergen_code);
          allergenByItem.set(a.item_id, arr);
        }

        const bizDate = bizDateRes.rows[0]?.biz_date ?? new Date().toISOString().slice(0, 10);
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [
          `${tbl.venue_id}:${bizDate}`,
        ]);
        const [numRes, roundRes] = await Promise.all([
          client.query<{ max_num: number }>(
            `SELECT COALESCE(MAX(NULLIF(regexp_replace(number, '[^0-9]', '', 'g'), '')::int), 0) AS max_num
             FROM orders WHERE venue_id = $1 AND business_date = $2::date`,
            [tbl.venue_id, bizDate],
          ),
          client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM orders WHERE session_id = $1`, [
            sessionId,
          ]),
        ]);

        const orderId = uuidv7();
        const orderNumber = formatOrderNumber((numRes.rows[0]?.max_num ?? 0) + 1);
        const roundNo = (roundRes.rows[0]?.cnt ?? 0) + 1;
        const taxInclusiveDefault = tbl.tax_mode === 'inclusive';
        const currency = tbl.currency.trim();

        const preparedLines: Array<{
          itemId: string;
          name: string;
          variantName: string | null;
          unitPriceMinor: number;
          lineTotalMinor: number;
          taxRateBps: number;
          taxInclusive: boolean;
          qty: number;
          notes: string | null;
          stationId: string | null;
          course: number;
          prepTimeS: number;
          requiresAgeCheck: boolean;
          allergens: string[];
          modifiers: Array<{ name: string; priceDeltaMinor: number }>;
        }> = [];

        let orderSubtotal = 0;
        for (const line of b.items) {
          const item = itemMap.get(line.itemId);
          if (item === undefined || !item.is_available) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
              httpStatus: 409,
              message: `Dish ${line.itemId} is unavailable`,
            });
          }
          if (item.stock_mode === 'finite') {
            const dec = await client.query(
              `UPDATE menu_items SET stock_count = stock_count - $2,
                 is_available = CASE WHEN stock_count - $2 <= 0 THEN false ELSE is_available END,
                 updated_at = NOW()
               WHERE id = $1 AND stock_mode = 'finite' AND stock_count >= $2`,
              [item.id, line.qty],
            );
            if ((dec.rowCount ?? 0) === 0) {
              throw new AppError({
                code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
                httpStatus: 409,
                message: 'Insufficient finite stock',
              });
            }
          }
          const resolvedTrans = resolveTranslation(
            transMap.get(item.id) ?? [],
            tbl.default_locale,
            tbl.default_locale,
          );
          const name = resolvedTrans.name.length > 0 ? resolvedTrans.name : 'Menu Item';
          const modCheck = validateModifierSelections(
            groupsByItem.get(item.id) ?? [],
            line.modifierIds,
            item.id,
            name,
          );
          if (!modCheck.valid) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: modCheck.issues[0]?.message ?? 'Invalid modifiers',
            });
          }
          const variant = line.variantId !== undefined && line.variantId !== null ? variantMap.get(line.variantId) : undefined;
          const unitPriceMinor = computeUnitPriceWithModifiers(
            Number(item.base_price_minor),
            variant !== undefined
              ? {
                  priceDeltaMinor:
                    variant.price_delta_minor !== null ? Number(variant.price_delta_minor) : null,
                  absolutePriceMinor:
                    variant.absolute_price_minor !== null ? Number(variant.absolute_price_minor) : null,
                }
              : null,
            modCheck.selectedModifiers,
          );
          const lineTotalMinor = unitPriceMinor * line.qty;
          orderSubtotal += lineTotalMinor;
          preparedLines.push({
            itemId: item.id,
            name,
            variantName: variant?.name ?? null,
            unitPriceMinor,
            lineTotalMinor,
            taxRateBps: item.tax_rate_bps ?? 0,
            taxInclusive: item.inclusive_override ?? taxInclusiveDefault,
            qty: line.qty,
            notes: line.notes ?? null,
            stationId: item.station_id,
            course: line.course,
            prepTimeS: item.prep_time_s,
            requiresAgeCheck: item.requires_age_check,
            allergens: allergenByItem.get(item.id) ?? [],
            modifiers: modCheck.selectedModifiers.map((m) => ({
              name: m.name,
              priceDeltaMinor: m.priceDeltaMinor,
            })),
          });
        }

        await client.query(
          `INSERT INTO orders (
             id, tenant_id, session_id, venue_id, number, business_date, round_no,
             status, subtotal_minor, currency
           ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, 'submitted', $8, $9)`,
          [orderId, actor.tenantId, sessionId, tbl.venue_id, orderNumber, bizDate, roundNo, orderSubtotal, currency],
        );

        for (const pl of preparedLines) {
          const oiId = uuidv7();
          await client.query(
            `INSERT INTO order_items (
               id, tenant_id, venue_id, order_id, item_id, name_snapshot, variant_name,
               unit_price_minor, tax_rate_bps, tax_inclusive, qty, line_total_minor,
               currency, notes, station_id, course, status, prep_target_s,
               requires_age_check, allergen_snapshot
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'pending', $17, $18, $19::text[])`,
            [
              oiId,
              actor.tenantId,
              tbl.venue_id,
              orderId,
              pl.itemId,
              pl.name,
              pl.variantName,
              pl.unitPriceMinor,
              pl.taxRateBps,
              pl.taxInclusive,
              pl.qty,
              pl.lineTotalMinor,
              currency,
              pl.notes,
              pl.stationId,
              pl.course,
              pl.prepTimeS,
              pl.requiresAgeCheck,
              pl.allergens,
            ],
          );
          for (const mod of pl.modifiers) {
            await client.query(
              `INSERT INTO order_item_modifiers (id, tenant_id, order_item_id, name_snapshot, price_delta_minor)
               VALUES ($1, $2, $3, $4, $5)`,
              [uuidv7(), actor.tenantId, oiId, mod.name, mod.priceDeltaMinor],
            );
          }
        }

        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'staff', 'order.submitted', NULL, 'submitted', '{"assisted":true}'::jsonb)`,
          [uuidv7(), actor.tenantId, orderId, actor.userId],
        );

        let finalStatus: z.infer<typeof OrderStatusSchema> = 'submitted';
        let firedItemCount = 0;
        if (b.autoFire) {
          const fired = await confirmAndFireOrder(client, {
            tenantId: actor.tenantId,
            venueId: tbl.venue_id,
            sessionId,
            orderId,
            actorUserId: actor.userId,
            ip: request.ip,
          });
          finalStatus = fired.status;
          firedItemCount = fired.firedItemCount;
        }

        return {
          orderId,
          sessionId,
          number: orderNumber,
          status: finalStatus,
          firedItemCount,
        };
      });

      return reply.code(201).send(result);
    },
  );

  typed.post(
    '/v1/order-items/:id/void',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ITEM_VOID] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Void or comp an order item cleanly (requires manager permission if already served)',
        params: z.object({ id: UuidSchema }),
        body: OrderItemVoidSchema,
        response: {
          200: z.object({
            orderItemId: UuidSchema,
            status: OrderItemStatusSchema,
            orderStatus: OrderStatusSchema,
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      const canVoidServed = hasPermission(actor.role, Permission.ITEM_VOID_SERVED);

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const oiRes = await client.query<{
          id: string;
          order_id: string;
          venue_id: string;
          item_id: string;
          qty: number;
          status: OrderItemStatus;
          station_id: string | null;
        }>(
          `SELECT id, order_id, venue_id, item_id, qty, status, station_id
           FROM order_items WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const oi = oiRes.rows[0];
        if (oi === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order item not found' });
        }

        const trans = transitionOrderItem(oi.status, {
          type: 'VOID',
          reason: request.body.reason,
          canVoidServed,
        });
        if (!trans.ok) {
          if (oi.status === 'served' && !canVoidServed) {
            throw new AppError({
              code: ErrorCode.AUTH_FORBIDDEN,
              httpStatus: 403,
              message: trans.error.reason,
            });
          }
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: trans.error.reason,
          });
        }

        const orderRes = await client.query<{ id: string; session_id: string; status: string }>(
          `SELECT id, session_id, status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [oi.order_id],
        );
        const order = orderRes.rows[0];
        if (order === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
        }

        await client.query(
          `UPDATE order_items SET status = 'voided', voided_at = NOW(), void_reason = $2, updated_at = NOW() WHERE id = $1`,
          [oi.id, request.body.reason],
        );

        if (oi.status === 'pending') {
          await client.query(
            `UPDATE menu_items SET stock_count = stock_count + $2, is_available = true, updated_at = NOW()
             WHERE id = $1 AND stock_mode = 'finite'`,
            [oi.item_id, oi.qty],
          );
        }

        const siblingsRes = await client.query<{ status: OrderItemStatus; line_total_minor: string }>(
          `SELECT status, line_total_minor::text FROM order_items WHERE order_id = $1`,
          [order.id],
        );
        const newSubtotal = siblingsRes.rows
          .filter((r) => r.status !== 'voided')
          .reduce((acc, r) => acc + Number(r.line_total_minor), 0);
        const nextOrderStatus = deriveOrderStatusFromItems(
          OrderStatusSchema.parse(order.status),
          siblingsRes.rows.map((r) => r.status),
        );

        await client.query(
          `UPDATE orders SET subtotal_minor = $2, status = $3, version = version + 1, updated_at = NOW() WHERE id = $1`,
          [order.id, newSubtotal, nextOrderStatus],
        );

        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'staff', 'order.item.voided', $5, 'voided', $6::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            order.id,
            actor.userId,
            oi.status,
            JSON.stringify({ orderItemId: oi.id, reason: request.body.reason, comp: request.body.comp }),
          ],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', $4, 'order_item', $5, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            request.body.comp ? 'order_item.comp' : 'order_item.void',
            oi.id,
            JSON.stringify({ reason: request.body.reason, comp: request.body.comp }),
            request.ip,
          ],
        );

        const voidPayload = JSON.stringify({
          orderId: order.id,
          orderItemId: oi.id,
          reason: request.body.reason,
        });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'order.item.voided', $5::jsonb),
             ($6, $2, $3, $7, 'order.item.voided', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            oi.venue_id,
            `session:${order.session_id}`,
            voidPayload,
            uuidv7(),
            `venue:${oi.venue_id}:orders`,
          ],
        );
        if (oi.station_id !== null) {
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'order.item.voided', $5::jsonb)`,
            [
              uuidv7(),
              actor.tenantId,
              oi.venue_id,
              `venue:${oi.venue_id}:station:${oi.station_id}`,
              voidPayload,
            ],
          );
        }

        return {
          orderItemId: oi.id,
          status: trans.state,
          orderStatus: nextOrderStatus,
        };
      });
    },
  );

  typed.post(
    '/v1/sessions/:id/transfer',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Transfer an active table session to another free table',
        params: z.object({ id: UuidSchema }),
        body: TableTransferSchema,
        response: {
          200: z.object({ sessionId: UuidSchema, fromTableId: UuidSchema, toTableId: UuidSchema }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const sRes = await client.query<{
          id: string;
          venue_id: string;
          table_id: string;
          status: string;
        }>(
          `SELECT id, venue_id, table_id, status FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const sess = sRes.rows[0];
        if (sess === undefined || !['open', 'ordering', 'paying'].includes(sess.status)) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Active table session not found',
          });
        }
        if (sess.table_id === request.body.toTableId) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'Destination table must differ from source table',
          });
        }

        const lockOrder = [sess.table_id, request.body.toTableId].sort();
        const tblRes = await client.query<{ id: string; venue_id: string; status: TableStatus }>(
          `SELECT id, venue_id, status FROM tables WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
          [lockOrder],
        );
        const fromTbl = tblRes.rows.find((t) => t.id === sess.table_id);
        const toTbl = tblRes.rows.find((t) => t.id === request.body.toTableId);
        if (fromTbl === undefined || toTbl === undefined || toTbl.venue_id !== sess.venue_id) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Destination table not found' });
        }
        if (toTbl.status !== 'free') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `Destination table is currently ${toTbl.status}`,
          });
        }

        await client.query(`UPDATE table_sessions SET table_id = $2, updated_at = NOW() WHERE id = $1`, [
          sess.id,
          toTbl.id,
        ]);
        await client.query(`UPDATE tables SET status = 'free', updated_at = NOW() WHERE id = $1`, [
          fromTbl.id,
        ]);
        await client.query(`UPDATE tables SET status = 'occupied', updated_at = NOW() WHERE id = $1`, [
          toTbl.id,
        ]);
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'session.transfer', 'table_session', $4, $5::jsonb, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            sess.id,
            JSON.stringify({ tableId: fromTbl.id }),
            JSON.stringify({ tableId: toTbl.id }),
            request.ip,
          ],
        );
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'table.status_changed', $5::jsonb),
             ($6, $2, $3, $4, 'table.status_changed', $7::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            sess.venue_id,
            `venue:${sess.venue_id}:floor`,
            JSON.stringify({ tableId: fromTbl.id, from: fromTbl.status, to: 'free' }),
            uuidv7(),
            JSON.stringify({ tableId: toTbl.id, from: toTbl.status, to: 'occupied' }),
          ],
        );

        return { sessionId: sess.id, fromTableId: fromTbl.id, toTableId: toTbl.id };
      });
    },
  );

  typed.post(
    '/v1/sessions/:id/merge',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Merge a source session orders/cart/participants into a target active session',
        params: z.object({ id: UuidSchema }),
        body: TableMergeSchema,
        response: {
          200: z.object({ sourceSessionId: UuidSchema, targetSessionId: UuidSchema }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      if (request.params.id === request.body.targetSessionId) {
        throw new AppError({ code: ErrorCode.VALIDATION_ERROR, httpStatus: 400, message: 'Cannot merge session into itself' });
      }

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const lockIds = [request.params.id, request.body.targetSessionId].sort();
        const sRes = await client.query<{ id: string; venue_id: string; table_id: string; status: string }>(
          `SELECT id, venue_id, table_id, status FROM table_sessions WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
          [lockIds],
        );
        const src = sRes.rows.find((s) => s.id === request.params.id);
        const dst = sRes.rows.find((s) => s.id === request.body.targetSessionId);
        if (
          src === undefined ||
          dst === undefined ||
          src.venue_id !== dst.venue_id ||
          !['open', 'ordering', 'paying'].includes(src.status) ||
          !['open', 'ordering', 'paying'].includes(dst.status)
        ) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Both sessions must be active in the same venue',
          });
        }

        const srcActivePay = await client.query<{ id: string }>(
          `SELECT p.id
           FROM payments p
           JOIN bills b ON b.id = p.bill_id
           WHERE b.session_id = $1
             AND p.status IN ('initiated', 'pending', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded', 'refunded')
           LIMIT 1`,
          [src.id],
        );
        if (srcActivePay.rows[0] !== undefined) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Cannot merge source session with active or captured payments',
          });
        }

        const srcBillRes = await client.query<{ id: string }>(
          `SELECT id FROM bills WHERE session_id = $1 LIMIT 1 FOR UPDATE`,
          [src.id],
        );

        await client.query(`UPDATE orders SET session_id = $2, updated_at = NOW() WHERE session_id = $1`, [
          src.id,
          dst.id,
        ]);
        await client.query(`UPDATE service_requests SET session_id = $2 WHERE session_id = $1`, [
          src.id,
          dst.id,
        ]);
        await client.query(
          `UPDATE session_participants SET session_id = $2, is_host = false WHERE session_id = $1`,
          [src.id, dst.id],
        );
        await client.query(
          `UPDATE table_sessions SET status = 'closed', closed_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [src.id],
        );
        if (dst.status === 'open') {
          const next = transitionTableSession('open', { type: 'ADD_FIRST_ITEM' });
          if (next.ok) {
            await client.query(`UPDATE table_sessions SET status = $2, updated_at = NOW() WHERE id = $1`, [
              dst.id,
              next.state,
            ]);
          }
        }
        await client.query(`UPDATE tables SET status = 'free', updated_at = NOW() WHERE id = $1`, [
          src.table_id,
        ]);

        const dstBillSynced = await syncAndLoadBill(client, { sessionId: dst.id });
        const srcBillId = srcBillRes.rows[0]?.id;
        if (srcBillId !== undefined) {
          await client.query(`UPDATE bill_adjustments SET bill_id = $2 WHERE bill_id = $1`, [
            srcBillId,
            dstBillSynced.bill.id,
          ]);
          await client.query(`DELETE FROM bill_lines WHERE bill_id = $1`, [srcBillId]);
          await client.query(
            `UPDATE bills
             SET status = 'void', subtotal_minor = 0, total_minor = 0, balance_minor = 0,
                 version = version + 1, updated_at = NOW()
             WHERE id = $1`,
            [srcBillId],
          );
          await syncAndLoadBill(client, { sessionId: dst.id });
        }

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'session.merge', 'table_session', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            dst.id,
            JSON.stringify({ mergedFromSessionId: src.id, sharedBillId: dstBillSynced.bill.id }),
            request.ip,
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'session.closed', $5::jsonb),
             ($6, $2, $3, $7, 'table.status_changed', $8::jsonb),
             ($9, $2, $3, $10, 'bill.updated', $11::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            src.venue_id,
            `session:${src.id}`,
            JSON.stringify({ sessionId: src.id, tableId: src.table_id, reason: 'merged' }),
            uuidv7(),
            `venue:${src.venue_id}:floor`,
            JSON.stringify({ tableId: src.table_id, from: 'occupied', to: 'free' }),
            uuidv7(),
            `session:${dst.id}`,
            JSON.stringify({ billId: dstBillSynced.bill.id, version: dstBillSynced.bill.version }),
          ],
        );

        return { sourceSessionId: src.id, targetSessionId: dst.id };
      });
    },
  );

  typed.post(
    '/v1/sessions/:id/abandon',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VOID] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Mark an active ordering/paying table session as abandoned walk-out and record unpaid loss',
        params: z.object({ id: UuidSchema }),
        body: SessionAbandonSchema,
        response: {
          200: z.object({
            sessionId: UuidSchema,
            status: z.literal('abandoned'),
            walkoutLossMinor: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const sRes = await client.query<{
          id: string;
          venue_id: string;
          table_id: string;
          status: string;
        }>(
          `SELECT id, venue_id, table_id, status FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const sess = sRes.rows[0];
        if (sess === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Session not found' });
        }
        if (actor.venueId !== null && sess.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
        }

        const walkTrans = transitionTableSession(TableSessionStatusSchema.parse(sess.status), {
          type: 'MARK_WALKOUT',
        });
        if (!walkTrans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: walkTrans.error.reason,
          });
        }

        const synced = await syncAndLoadBill(client, { sessionId: sess.id });
        const walkoutLossMinor = synced.bill.balanceMinor;

        if (synced.bill.status !== 'void' && synced.bill.status !== 'paid') {
          if (walkoutLossMinor > 0) {
            await client.query(
              `INSERT INTO bill_adjustments (id, tenant_id, bill_id, kind, amount_minor, reason, applied_by_user_id)
               VALUES ($1, $2, $3, 'walkout', $4, $5, $6)`,
              [
                uuidv7(),
                actor.tenantId,
                synced.bill.id,
                walkoutLossMinor,
                request.body.reason,
                actor.userId,
              ],
            );
          }
          await client.query(
            `UPDATE bills SET status = 'void', balance_minor = 0, version = version + 1, updated_at = NOW() WHERE id = $1`,
            [synced.bill.id],
          );
        }

        await client.query(
          `UPDATE table_sessions
           SET status = 'abandoned', closed_at = NOW(), version = version + 1, updated_at = NOW()
           WHERE id = $1`,
          [sess.id],
        );

        const tblRes = await client.query<{ status: TableStatus }>(
          `SELECT status FROM tables WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [sess.table_id],
        );
        const prevTableStatus = tblRes.rows[0]?.status ?? 'occupied';
        await client.query(`UPDATE tables SET status = 'dirty', updated_at = NOW() WHERE id = $1`, [
          sess.table_id,
        ]);

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'session.abandon', 'table_session', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            sess.id,
            JSON.stringify({ reason: request.body.reason, walkoutLossMinor }),
            request.ip,
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'session.closed', $5::jsonb),
             ($6, $2, $3, $7, 'table.status_changed', $8::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            sess.venue_id,
            `session:${sess.id}`,
            JSON.stringify({ sessionId: sess.id, tableId: sess.table_id, reason: 'abandoned', walkoutLossMinor }),
            uuidv7(),
            `venue:${sess.venue_id}:floor`,
            JSON.stringify({ tableId: sess.table_id, from: prevTableStatus, to: 'dirty' }),
          ],
        );

        return {
          sessionId: sess.id,
          status: 'abandoned' as const,
          walkoutLossMinor,
        };
      });
    },
  );

  typed.patch(
    '/v1/tables/:id/status',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Update table operational status (free, dirty, blocked, occupied, paying, needs_help)',
        params: z.object({ id: UuidSchema }),
        body: TableStatusUpdateSchema,
        response: { 200: z.object({ id: UuidSchema, status: TableStatusSchema }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const tblRes = await client.query<{ id: string; venue_id: string; status: string }>(
          `SELECT id, venue_id, status FROM tables WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const tbl = tblRes.rows[0];
        if (tbl === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }
        if (request.body.status === 'free') {
          const activeSess = await client.query(
            `SELECT id FROM table_sessions WHERE table_id = $1 AND status IN ('open', 'ordering', 'paying') LIMIT 1`,
            [tbl.id],
          );
          if (activeSess.rows.length > 0) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: 'Cannot mark table free while a session is active',
            });
          }
        }

        await client.query(`UPDATE tables SET status = $2, updated_at = NOW() WHERE id = $1`, [
          tbl.id,
          request.body.status,
        ]);
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            tbl.venue_id,
            `venue:${tbl.venue_id}:floor`,
            JSON.stringify({ tableId: tbl.id, from: tbl.status, to: request.body.status }),
          ],
        );

        return { id: tbl.id, status: request.body.status };
      });
    },
  );

  typed.patch(
    '/v1/sessions/:id/note',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Set or clear table-level kitchen/allergy note surfaced on all KDS tickets',
        params: z.object({ id: UuidSchema }),
        body: SessionTableNoteSchema,
        response: { 200: z.object({ sessionId: UuidSchema, tableNote: z.string().nullable() }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ id: string; venue_id: string }>(
          `SELECT id, venue_id FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const sess = res.rows[0];
        if (sess === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Session not found' });
        }
        if (actor.venueId !== null && sess.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
        }
        await client.query(`UPDATE table_sessions SET table_note = $2, updated_at = NOW() WHERE id = $1`, [
          sess.id,
          request.body.tableNote,
        ]);
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'session.updated', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            sess.venue_id,
            `venue:${sess.venue_id}:expo`,
            JSON.stringify({ sessionId: sess.id, tableNote: request.body.tableNote }),
          ],
        );
        return { sessionId: sess.id, tableNote: request.body.tableNote };
      });
    },
  );

  typed.post(
    '/v1/sessions/:id/split',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_CONFIRM] } },
      schema: {
        tags: ['staff-orders'],
        summary: 'Split selected unpaid items from an active session onto a new table session',
        params: z.object({ id: UuidSchema }),
        body: TableSplitSchema,
        response: {
          200: z.object({
            sourceSessionId: UuidSchema,
            newSessionId: UuidSchema,
            movedItemCount: z.number().int().positive(),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      return withTenantDb(pool, actor.tenantId, async (client) => {
        const srcRes = await client.query<{ id: string; venue_id: string; locale: string; status: string }>(
          `SELECT id, venue_id, locale, status FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.params.id],
        );
        const src = srcRes.rows[0];
        if (src === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Source session not found' });
        }
        if (actor.venueId !== null && src.venue_id !== actor.venueId) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue' });
        }
        const dstTblRes = await client.query<{ id: string; venue_id: string; status: string }>(
          `SELECT id, venue_id, status FROM tables WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [request.body.toTableId],
        );
        const dstTbl = dstTblRes.rows[0];
        if (dstTbl === undefined || dstTbl.venue_id !== src.venue_id) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Target table not found in venue' });
        }
        if (dstTbl.status !== 'free') {
          throw new AppError({ code: ErrorCode.CONFLICT_STATE_TRANSITION, httpStatus: 409, message: 'Target table must be free to split into' });
        }

        const lockedRes = await client.query<{ order_item_id: string }>(
          `SELECT bl.order_item_id
           FROM bill_lines bl
           JOIN payment_allocations pa ON pa.bill_line_id = bl.id
           JOIN payments p ON p.id = pa.payment_id
           WHERE bl.order_item_id = ANY($1::uuid[])
             AND p.status IN ('initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded')`,
          [request.body.orderItemIds],
        );
        if (lockedRes.rows.length > 0) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Cannot split items already paid or locked in an active payment',
          });
        }

        const newSessionId = uuidv7();
        const hostPid = uuidv7();
        const splitCode = Array.from(randomBytes(4), (b) => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 32] ?? 'A').join('');
        await client.query(
          `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status, host_participant_id, locale, source)
           VALUES ($1, $2, $3, $4, $5, 'ordering', $6, $7, 'staff')`,
          [newSessionId, actor.tenantId, src.venue_id, dstTbl.id, splitCode, hostPid, src.locale],
        );
        await client.query(
          `INSERT INTO session_participants (id, tenant_id, session_id, display_name, is_host)
           VALUES ($1, $2, $3, 'Split Table', true)`,
          [hostPid, actor.tenantId, newSessionId],
        );
        await client.query(
          `INSERT INTO carts (id, tenant_id, session_id, version, state)
           VALUES ($1, $2, $3, 1, 'active')`,
          [uuidv7(), actor.tenantId, newSessionId],
        );

        const itemsToMove = await client.query<{
          id: string;
          order_id: string;
          line_total_minor: string;
          tax_rate_bps: number;
          tax_inclusive: boolean;
          currency: string;
          status: string;
        }>(
          `SELECT oi.id, oi.order_id, oi.line_total_minor::text, oi.tax_rate_bps, oi.tax_inclusive, oi.currency, oi.status
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE oi.id = ANY($1::uuid[]) AND o.session_id = $2 AND oi.status <> 'voided'
           FOR UPDATE OF oi`,
          [request.body.orderItemIds, src.id],
        );
        if (itemsToMove.rows.length !== request.body.orderItemIds.length) {
          throw new AppError({ code: ErrorCode.VALIDATION_ERROR, httpStatus: 400, message: 'One or more items do not belong to source session' });
        }

        const bizDate = new Date().toISOString().slice(0, 10);
        const newOrderId = uuidv7();
        const subtotalMinor = itemsToMove.rows.reduce(
          (sum, it) => sum + computeLineTaxBreakdown(Number(it.line_total_minor), it.tax_rate_bps, it.tax_inclusive).netMinor,
          0,
        );
        const currency = itemsToMove.rows[0]?.currency ?? 'INR';
        await client.query(
          `INSERT INTO orders (id, tenant_id, session_id, venue_id, number, business_date, round_no, status, subtotal_minor, currency)
           VALUES ($1, $2, $3, $4, $5, $6::date, 1, 'confirmed', $7, $8)`,
          [newOrderId, actor.tenantId, newSessionId, src.venue_id, formatOrderNumber(Math.floor(Date.now() % 900) + 100), bizDate, subtotalMinor, currency],
        );

        await client.query(`UPDATE order_items SET order_id = $1, updated_at = NOW() WHERE id = ANY($2::uuid[])`, [
          newOrderId,
          request.body.orderItemIds,
        ]);
        await client.query(`UPDATE tables SET status = 'occupied', updated_at = NOW() WHERE id = $1`, [dstTbl.id]);

        const [srcBill, dstBill] = await Promise.all([
          syncAndLoadBill(client, { sessionId: src.id, lock: true }),
          syncAndLoadBill(client, { sessionId: newSessionId, lock: true }),
        ]);

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'session.split', 'table_session', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            src.id,
            JSON.stringify({ newSessionId, toTableId: dstTbl.id, itemCount: itemsToMove.rows.length }),
            request.ip,
          ],
        );
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'bill.updated', $5::jsonb),
             ($6, $2, $3, $7, 'bill.updated', $8::jsonb),
             ($9, $2, $3, $10, 'table.status_changed', $11::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            src.venue_id,
            `session:${src.id}`,
            JSON.stringify({ billId: srcBill.bill.id, version: srcBill.bill.version }),
            uuidv7(),
            `session:${newSessionId}`,
            JSON.stringify({ billId: dstBill.bill.id, version: dstBill.bill.version }),
            uuidv7(),
            `venue:${src.venue_id}:floor`,
            JSON.stringify({ tableId: dstTbl.id, from: 'free', to: 'occupied' }),
          ],
        );

        return {
          sourceSessionId: src.id,
          newSessionId,
          movedItemCount: itemsToMove.rows.length,
        };
      });
    },
  );
}
