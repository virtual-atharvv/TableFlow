import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  ErrorCode,
  FloorLiveTableSchema,
  GuestServiceRequestCreateSchema,
  Permission,
  ServiceRequestStatusSchema,
  ServiceRequestTypeSchema,
  ServiceRequestViewSchema,
  transitionServiceRequest,
  UuidSchema,
  uuidv7,
  type FloorLiveTable,
  type ServiceRequestStatus,
  type ServiceRequestType,
  type ServiceRequestView,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import { dispatchVenuePush, NoopPushTransport, type PushTransport } from '../lib/push.js';
import {
  requireActor,
  requireGuest,
  requireStaff,
  type AuthenticatedActor,
} from '../plugins/auth.js';

async function loadAssignedSectionIds(
  client: pg.PoolClient,
  actor: AuthenticatedActor,
): Promise<readonly string[]> {
  if (actor.kind !== 'staff' || actor.role !== 'waiter') {
    return [];
  }
  const res = await client.query<{ section_ids: string[] | null }>(
    `SELECT section_ids FROM memberships WHERE user_id = $1 AND tenant_id = $2 LIMIT 1`,
    [actor.userId, actor.tenantId],
  );
  return res.rows[0]?.section_ids ?? [];
}

async function resolveVenueId(
  client: pg.PoolClient,
  actorVenueId: string | null,
  requestedVenueId: string | undefined,
): Promise<string> {
  if (actorVenueId !== null && requestedVenueId !== undefined && actorVenueId !== requestedVenueId) {
    throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
  }
  const target = requestedVenueId ?? actorVenueId;
  if (target !== null) {
    return target;
  }
  const res = await client.query<{ id: string }>(`SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`);
  const id = res.rows[0]?.id;
  if (id === undefined) {
    throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
  }
  return id;
}

export async function escalateOverdueServiceRequests(
  pool: pg.Pool,
  escalationSeconds = 180,
): Promise<number> {
  return withSystemDb(pool, async (client) => {
    const overdueRes = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      session_id: string;
      table_id: string;
      status: ServiceRequestStatus;
    }>(
      `SELECT id, tenant_id, venue_id, session_id, table_id, status
       FROM service_requests
       WHERE status = 'open' AND created_at < NOW() - ($1 || ' seconds')::interval
       FOR UPDATE`,
      [escalationSeconds],
    );

    let escalated = 0;
    for (const row of overdueRes.rows) {
      const trans = transitionServiceRequest(row.status, { type: 'ESCALATE_SLA' });
      if (!trans.ok) {
        continue;
      }
      await client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
        row.id,
        trans.state,
      ]);
      const escPayload = JSON.stringify({ requestId: row.id, tableId: row.table_id });
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
           ($1, $2, $3, $4, 'service_request.escalated', $5::jsonb),
           ($6, $2, $3, $7, 'service_request.escalated', $5::jsonb)`,
        [
          uuidv7(),
          row.tenant_id,
          row.venue_id,
          `venue:${row.venue_id}:floor`,
          escPayload,
          uuidv7(),
          `session:${row.session_id}`,
        ],
      );
      escalated += 1;
    }
    return escalated;
  });
}

export function registerServiceRequestRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  pushTransport: PushTransport = new NoopPushTransport(),
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/v1/guest/service-requests',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['service-requests'],
        summary: 'Call waiter or request assistance (with same-type coalescing and 30s cooldown)',
        body: GuestServiceRequestCreateSchema,
        response: {
          200: ServiceRequestViewSchema.extend({ coalesced: z.literal(true) }),
          201: ServiceRequestViewSchema.extend({ coalesced: z.literal(false) }),
        },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request, 'Unauthorized');

      const outcome = await withTenantDb(pool, guest.tenantId, async (client) => {
        const tblRes = await client.query<{
          id: string;
          code: string;
          label: string;
          section_id: string | null;
          status: string;
        }>(
          `SELECT id, code, label, section_id, status FROM tables WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [guest.tableId],
        );
        const tbl = tblRes.rows[0];
        if (tbl === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }

        const existingSameRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          table_id: string;
          type: ServiceRequestType;
          note: string | null;
          status: ServiceRequestStatus;
          assignee_id: string | null;
          created_at: Date;
          acknowledged_at: Date | null;
          resolved_at: Date | null;
        }>(
          `SELECT id, venue_id, session_id, table_id, type, note, status, assignee_id, created_at, acknowledged_at, resolved_at
           FROM service_requests
           WHERE session_id = $1 AND type = $2 AND status IN ('open', 'escalated')
           ORDER BY created_at DESC LIMIT 1`,
          [guest.sessionId, request.body.type],
        );
        const sameOpen = existingSameRes.rows[0];
        if (sameOpen !== undefined) {
          return {
            coalesced: true as const,
            view: {
              id: sameOpen.id,
              venueId: sameOpen.venue_id,
              sessionId: sameOpen.session_id,
              tableId: sameOpen.table_id,
              tableCode: tbl.code,
              tableLabel: tbl.label,
              sectionId: tbl.section_id,
              type: sameOpen.type,
              note: sameOpen.note,
              status: sameOpen.status,
              assigneeId: sameOpen.assignee_id,
              createdAt: sameOpen.created_at.toISOString(),
              acknowledgedAt: sameOpen.acknowledged_at?.toISOString() ?? null,
              resolvedAt: sameOpen.resolved_at?.toISOString() ?? null,
              ageSeconds: Math.max(0, Math.floor((Date.now() - sameOpen.created_at.getTime()) / 1000)),
            } satisfies ServiceRequestView,
          };
        }

        const recentRes = await client.query<{ elapsed_s: number }>(
          `SELECT EXTRACT(EPOCH FROM (NOW() - created_at))::float8 AS elapsed_s
           FROM service_requests
           WHERE session_id = $1 AND status IN ('open', 'acknowledged', 'escalated')
           ORDER BY created_at DESC LIMIT 1`,
          [guest.sessionId],
        );
        const elapsed = recentRes.rows[0]?.elapsed_s;
        if (elapsed !== undefined && elapsed < 30) {
          const retryAfter = Math.max(1, Math.ceil(30 - elapsed));
          throw new AppError({
            code: ErrorCode.RATE_LIMIT_EXCEEDED,
            httpStatus: 429,
            message: `Your server has just been notified; please wait ${retryAfter}s before sending another request.`,
            details: { retryAfterSeconds: retryAfter },
          });
        }

        const reqId = uuidv7();
        const ins = await client.query<{ created_at: Date }>(
          `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, note, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
           RETURNING created_at`,
          [reqId, guest.tenantId, guest.venueId, guest.sessionId, guest.tableId, request.body.type, request.body.note ?? null],
        );

        if (tbl.status !== 'needs_help') {
          await client.query(`UPDATE tables SET status = 'needs_help', updated_at = NOW() WHERE id = $1`, [
            tbl.id,
          ]);
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              `venue:${guest.venueId}:floor`,
              JSON.stringify({ tableId: tbl.id, from: tbl.status, to: 'needs_help' }),
            ],
          );
        }

        const reqPayload = JSON.stringify({
          requestId: reqId,
          tableId: guest.tableId,
          type: request.body.type,
        });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'service_request.created', $5::jsonb),
             ($6, $2, $3, $7, 'service_request.created', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `venue:${guest.venueId}:floor`,
            reqPayload,
            uuidv7(),
            `session:${guest.sessionId}`,
          ],
        );

        const createdAt = ins.rows[0]?.created_at ?? new Date();
        return {
          coalesced: false as const,
          view: {
            id: reqId,
            venueId: guest.venueId,
            sessionId: guest.sessionId,
            tableId: tbl.id,
            tableCode: tbl.code,
            tableLabel: tbl.label,
            sectionId: tbl.section_id,
            type: request.body.type,
            note: request.body.note ?? null,
            status: 'open',
            assigneeId: null,
            createdAt: createdAt.toISOString(),
            acknowledgedAt: null,
            resolvedAt: null,
            ageSeconds: 0,
          } satisfies ServiceRequestView,
        };
      });

      if (outcome.coalesced) {
        return reply.code(200).send({ ...outcome.view, coalesced: true as const });
      }
      await dispatchVenuePush(pool, pushTransport, {
        tenantId: guest.tenantId,
        venueId: guest.venueId,
        actorKind: 'staff',
        title: `${outcome.view.tableLabel} needs assistance`,
        body: `${outcome.view.type.replaceAll('_', ' ')}${outcome.view.note ? `: ${outcome.view.note}` : ''}`,
        url: '/floor',
      }).catch(() => undefined);
      return reply.code(201).send({ ...outcome.view, coalesced: false as const });
    },
  );

  typed.get(
    '/v1/service-requests',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['service-requests'],
        summary: 'List waiter call / assistance requests ordered by SLA urgency',
        querystring: z.object({
          venueId: UuidSchema.optional(),
          sectionId: UuidSchema.optional(),
          status: ServiceRequestStatusSchema.optional(),
        }),
        response: { 200: z.object({ requests: z.array(ServiceRequestViewSchema) }) },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const rows = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueId(client, actor.venueId, request.query.venueId);
        const assignedSections = await loadAssignedSectionIds(client, actor);
        if (
          assignedSections.length > 0 &&
          request.query.sectionId !== undefined &&
          !assignedSections.includes(request.query.sectionId)
        ) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'Forbidden section scope',
          });
        }
        const sectionFilter = assignedSections.length > 0 ? [...assignedSections] : null;
        const res = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          table_id: string;
          table_code: string;
          table_label: string;
          section_id: string | null;
          type: ServiceRequestType;
          note: string | null;
          status: ServiceRequestStatus;
          assignee_id: string | null;
          created_at: Date;
          acknowledged_at: Date | null;
          resolved_at: Date | null;
        }>(
          `SELECT sr.id, sr.venue_id, sr.session_id, sr.table_id, t.code AS table_code,
                  t.label AS table_label, t.section_id, sr.type, sr.note, sr.status,
                  sr.assignee_id, sr.created_at, sr.acknowledged_at, sr.resolved_at
           FROM service_requests sr
           JOIN tables t ON t.id = sr.table_id
           WHERE sr.venue_id = $1
             AND ($2::text IS NULL OR sr.status = $2)
             AND ($3::uuid IS NULL OR t.section_id = $3)
             AND ($4::uuid[] IS NULL OR t.section_id IS NULL OR t.section_id = ANY($4::uuid[]))
           ORDER BY CASE sr.status
             WHEN 'escalated' THEN 0
             WHEN 'open' THEN 1
             WHEN 'acknowledged' THEN 2
             ELSE 3
           END ASC, sr.created_at ASC
           LIMIT 100`,
          [venueId, request.query.status ?? null, request.query.sectionId ?? null, sectionFilter],
        );
        return res.rows;
      });

      const now = Date.now();
      return {
        requests: rows.map((r) => ({
          id: r.id,
          venueId: r.venue_id,
          sessionId: r.session_id,
          tableId: r.table_id,
          tableCode: r.table_code,
          tableLabel: r.table_label,
          sectionId: r.section_id,
          type: ServiceRequestTypeSchema.parse(r.type),
          note: r.note,
          status: r.status,
          assigneeId: r.assignee_id,
          createdAt: r.created_at.toISOString(),
          acknowledgedAt: r.acknowledged_at?.toISOString() ?? null,
          resolvedAt: r.resolved_at?.toISOString() ?? null,
          ageSeconds: Math.max(0, Math.floor((now - r.created_at.getTime()) / 1000)),
        })),
      };
    },
  );

  typed.post(
    '/v1/service-requests/:id/ack',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.REQUEST_ACK] } },
      schema: {
        tags: ['service-requests'],
        summary: 'Acknowledge a guest service request',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ id: UuidSchema, status: ServiceRequestStatusSchema }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          status: ServiceRequestStatus;
          section_id: string | null;
        }>(
          `SELECT sr.id, sr.venue_id, sr.session_id, sr.status, t.section_id
           FROM service_requests sr
           JOIN tables t ON t.id = sr.table_id
           WHERE sr.id = $1
           LIMIT 1
           FOR UPDATE OF sr`,
          [request.params.id],
        );
        const sr = res.rows[0];
        if (sr === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Service request not found' });
        }
        const assignedSections = await loadAssignedSectionIds(client, actor);
        if (
          assignedSections.length > 0 &&
          sr.section_id !== null &&
          !assignedSections.includes(sr.section_id)
        ) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'Forbidden section scope',
          });
        }
        const trans = transitionServiceRequest(sr.status, { type: 'ACKNOWLEDGE' });
        if (!trans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: trans.error.reason,
          });
        }
        await client.query(
          `UPDATE service_requests
           SET status = $2, acknowledged_at = NOW(), acknowledged_by = $3, assignee_id = COALESCE(assignee_id, $3)
           WHERE id = $1`,
          [sr.id, trans.state, actor.userId],
        );
        const ackPayload = JSON.stringify({
          requestId: sr.id,
          acknowledgedByUserId: actor.userId,
        });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'service_request.acknowledged', $5::jsonb),
             ($6, $2, $3, $7, 'service_request.acknowledged', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            sr.venue_id,
            `venue:${sr.venue_id}:floor`,
            ackPayload,
            uuidv7(),
            `session:${sr.session_id}`,
          ],
        );
        return { id: sr.id, status: trans.state };
      });
    },
  );

  typed.post(
    '/v1/service-requests/:id/resolve',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.REQUEST_RESOLVE] } },
      schema: {
        tags: ['service-requests'],
        summary: 'Resolve a guest service request and restore table status when queue clears',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ id: UuidSchema, status: ServiceRequestStatusSchema }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          table_id: string;
          status: ServiceRequestStatus;
          section_id: string | null;
        }>(
          `SELECT sr.id, sr.venue_id, sr.session_id, sr.table_id, sr.status, t.section_id
           FROM service_requests sr
           JOIN tables t ON t.id = sr.table_id
           WHERE sr.id = $1
           LIMIT 1
           FOR UPDATE OF sr`,
          [request.params.id],
        );
        const sr = res.rows[0];
        if (sr === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Service request not found' });
        }
        const assignedSections = await loadAssignedSectionIds(client, actor);
        if (
          assignedSections.length > 0 &&
          sr.section_id !== null &&
          !assignedSections.includes(sr.section_id)
        ) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'Forbidden section scope',
          });
        }
        const trans = transitionServiceRequest(sr.status, { type: 'RESOLVE' });
        if (!trans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: trans.error.reason,
          });
        }
        await client.query(
          `UPDATE service_requests SET status = $2, resolved_at = NOW() WHERE id = $1`,
          [sr.id, trans.state],
        );

        const remainingRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM service_requests
           WHERE table_id = $1 AND status IN ('open', 'acknowledged', 'escalated')`,
          [sr.table_id],
        );
        if ((remainingRes.rows[0]?.cnt ?? 0) === 0) {
          const tblRes = await client.query<{ status: string }>(
            `SELECT status FROM tables WHERE id = $1 LIMIT 1 FOR UPDATE`,
            [sr.table_id],
          );
          if (tblRes.rows[0]?.status === 'needs_help') {
            const activeSess = await client.query<{ status: string }>(
              `SELECT status FROM table_sessions WHERE table_id = $1 AND status IN ('open', 'ordering', 'paying') LIMIT 1`,
              [sr.table_id],
            );
            const restoredStatus =
              activeSess.rows[0] !== undefined
                ? activeSess.rows[0].status === 'paying'
                  ? 'paying'
                  : 'occupied'
                : 'free';
            await client.query(`UPDATE tables SET status = $2, updated_at = NOW() WHERE id = $1`, [
              sr.table_id,
              restoredStatus,
            ]);
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
               VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
              [
                uuidv7(),
                actor.tenantId,
                sr.venue_id,
                `venue:${sr.venue_id}:floor`,
                JSON.stringify({ tableId: sr.table_id, from: 'needs_help', to: restoredStatus }),
              ],
            );
          }
        }

        const resPayload = JSON.stringify({ requestId: sr.id });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'service_request.resolved', $5::jsonb),
             ($6, $2, $3, $7, 'service_request.resolved', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            sr.venue_id,
            `venue:${sr.venue_id}:floor`,
            resPayload,
            uuidv7(),
            `session:${sr.session_id}`,
          ],
        );
        return { id: sr.id, status: trans.state };
      });
    },
  );

  typed.get(
    '/v1/floor/live',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['service-requests'],
        summary: 'Get live floor map state with active sessions and open call badges',
        querystring: z.object({ venueId: UuidSchema.optional() }),
        response: {
          200: z.object({
            venueId: UuidSchema,
            tables: z.array(FloorLiveTableSchema),
            requests: z.array(ServiceRequestViewSchema),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireActor(request);

      const data = await withTenantDb(pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueId(client, actor.venueId, request.query.venueId);
        const assignedSections = await loadAssignedSectionIds(client, actor);
        const sectionFilter = assignedSections.length > 0 ? [...assignedSections] : null;
        const [tblRes, reqRes] = await Promise.all([
          client.query<{
            id: string;
            floor_id: string;
            code: string;
            label: string;
            seats: number;
            shape: 'rect' | 'round';
            x: number;
            y: number;
            w: number;
            h: number;
            status: FloorLiveTable['status'];
            section_id: string | null;
            section_name: string | null;
            section_color: string | null;
            active_session_id: string | null;
            open_requests_count: number;
            has_escalated_request: boolean;
          }>(
            `SELECT t.id, t.floor_id, t.code, t.label, t.seats, t.shape, t.x, t.y, t.w, t.h,
                    t.status, t.section_id, sec.name AS section_name, sec.color AS section_color,
                    ts.id AS active_session_id,
                    COALESCE(req_agg.open_cnt, 0)::int AS open_requests_count,
                    COALESCE(req_agg.has_esc, false) AS has_escalated_request
             FROM tables t
             LEFT JOIN sections sec ON sec.id = t.section_id
             LEFT JOIN table_sessions ts ON ts.table_id = t.id AND ts.status IN ('open', 'ordering', 'paying')
             LEFT JOIN (
               SELECT table_id,
                      count(*) FILTER (WHERE status IN ('open', 'acknowledged', 'escalated')) AS open_cnt,
                      bool_or(status = 'escalated') AS has_esc
               FROM service_requests
               GROUP BY table_id
             ) req_agg ON req_agg.table_id = t.id
             WHERE t.venue_id = $1
               AND ($2::uuid[] IS NULL OR t.section_id IS NULL OR t.section_id = ANY($2::uuid[]))
             ORDER BY t.code ASC`,
            [venueId, sectionFilter],
          ),
          client.query<{
            id: string;
            venue_id: string;
            session_id: string;
            table_id: string;
            table_code: string;
            table_label: string;
            section_id: string | null;
            type: ServiceRequestType;
            note: string | null;
            status: ServiceRequestStatus;
            assignee_id: string | null;
            created_at: Date;
            acknowledged_at: Date | null;
            resolved_at: Date | null;
          }>(
            `SELECT sr.id, sr.venue_id, sr.session_id, sr.table_id, t.code AS table_code,
                    t.label AS table_label, t.section_id, sr.type, sr.note, sr.status,
                    sr.assignee_id, sr.created_at, sr.acknowledged_at, sr.resolved_at
             FROM service_requests sr
             JOIN tables t ON t.id = sr.table_id
             WHERE sr.venue_id = $1
               AND sr.status IN ('open', 'acknowledged', 'escalated')
               AND ($2::uuid[] IS NULL OR t.section_id IS NULL OR t.section_id = ANY($2::uuid[]))
             ORDER BY sr.created_at ASC`,
            [venueId, sectionFilter],
          ),
        ]);

        const now = Date.now();
        return {
          venueId,
          tables: tblRes.rows.map((r) => ({
            id: r.id,
            floorId: r.floor_id,
            code: r.code,
            label: r.label,
            seats: r.seats,
            shape: r.shape,
            x: r.x,
            y: r.y,
            w: r.w,
            h: r.h,
            status: r.status,
            sectionId: r.section_id,
            sectionName: r.section_name,
            sectionColor: r.section_color,
            activeSessionId: r.active_session_id,
            openRequestsCount: r.open_requests_count,
            hasEscalatedRequest: r.has_escalated_request,
          })),
          requests: reqRes.rows.map((r) => ({
            id: r.id,
            venueId: r.venue_id,
            sessionId: r.session_id,
            tableId: r.table_id,
            tableCode: r.table_code,
            tableLabel: r.table_label,
            sectionId: r.section_id,
            type: ServiceRequestTypeSchema.parse(r.type),
            note: r.note,
            status: r.status,
            assigneeId: r.assignee_id,
            createdAt: r.created_at.toISOString(),
            acknowledgedAt: r.acknowledged_at?.toISOString() ?? null,
            resolvedAt: r.resolved_at?.toISOString() ?? null,
            ageSeconds: Math.max(0, Math.floor((now - r.created_at.getTime()) / 1000)),
          })),
        };
      });

      return data;
    },
  );
}
