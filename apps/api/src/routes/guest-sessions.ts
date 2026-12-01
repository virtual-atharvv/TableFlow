import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  ErrorCode,
  GuestActorSchema,
  JoinCodeVerifySchema,
  JoinRequestCreateSchema,
  JoinRequestDecisionSchema,
  ParticipantUpdateSchema,
  SessionJoinModeSchema,
  SessionResolveRequestSchema,
  SessionResolveResponseSchema,
  UuidSchema,
  uuidv7,
  type ApiEnv,
  type GuestActor,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import { decryptField, sha256Hex } from '../lib/crypto.js';
import {
  haversineDistanceMeters,
  signGuestToken,
  verifyGuestToken,
  verifyQrSignature,
} from '../lib/qr.js';
import type { RateLimiter } from '../lib/rate-limit.js';
import { guestCookieName } from '../plugins/auth.js';

function generateFourCharCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = randomBytes(4);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length] ?? 'A').join('');
}

function setGuestCookie(
  reply: FastifyReply,
  isProd: boolean,
  token: string,
  cookieDomain?: string,
): void {
  const hasDomain = cookieDomain !== undefined && cookieDomain.length > 0;
  reply.setCookie(guestCookieName(isProd, hasDomain), token, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    ...(hasDomain ? { domain: cookieDomain } : {}),
    maxAge: 12 * 3600,
  });
}

export async function expireIdleSessions(pool: pg.Pool): Promise<number> {
  return withSystemDb(pool, async (client) => {
    const res = await client.query<{ id: string; table_id: string }>(
      `UPDATE table_sessions ts
       SET status = 'expired', closed_at = NOW(), updated_at = NOW()
       FROM venue_settings vs
       WHERE vs.venue_id = ts.venue_id
         AND ts.status = 'open'
         AND ts.updated_at < NOW() - (vs.idle_session_minutes || ' minutes')::interval
       RETURNING ts.id, ts.table_id`,
    );
    for (const row of res.rows) {
      await client.query(`UPDATE tables SET status = 'free', updated_at = NOW() WHERE id = $1`, [
        row.table_id,
      ]);
    }
    return res.rowCount ?? 0;
  });
}

export interface GuestSessionsDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
  readonly rateLimiter: RateLimiter;
}

export function registerGuestSessionRoutes(app: FastifyInstance, deps: GuestSessionsDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const isProd = deps.env.NODE_ENV === 'production';
  const cookieDomain = deps.env.COOKIE_DOMAIN;
  const hasCookieDomain = cookieDomain !== undefined && cookieDomain.length > 0;
  const activeGuestCookieName = guestCookieName(isProd, hasCookieDomain);

  typed.post(
    '/v1/guest/sessions/resolve',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Verify table QR HMAC signature and create or join an active table session',
        body: SessionResolveRequestSchema,
        response: {
          200: SessionResolveResponseSchema,
          202: SessionResolveResponseSchema,
        },
      },
    },
    async (request, reply) => {
      await deps.rateLimiter.enforce(`qr:${request.ip}`, { limit: 20, windowSeconds: 60 });
      const { venueSlug, tableCode, k, displayName, joinCode, geo } = request.body;
      const fingerprintHash = sha256Hex(`${request.ip}|${request.headers['user-agent'] ?? 'ua'}`);

      const resolved = await withSystemDb(deps.pool, async (client) => {
        const lookupRes = await client.query<{
          venue_id: string;
          tenant_id: string;
          default_locale: string;
          lat: number | null;
          lng: number | null;
          geofence_radius_m: number | null;
          session_join_mode: string | null;
          table_id: string | null;
          table_code: string | null;
          table_status: string | null;
          key_version: number | null;
          secret_enc: string | null;
        }>(
          `SELECT v.id AS venue_id, v.tenant_id, v.default_locale, v.lat, v.lng, v.geofence_radius_m,
                  vs.session_join_mode,
                  t.id AS table_id, t.code AS table_code, t.status AS table_status,
                  k.key_version, k.secret_enc
           FROM venues v
           LEFT JOIN venue_settings vs ON vs.venue_id = v.id
           LEFT JOIN tables t ON t.venue_id = v.id AND t.code = $2
           LEFT JOIN table_qr_keys k ON k.table_id = t.id AND k.active = true
           WHERE v.slug = $1`,
          [venueSlug, tableCode],
        );
        const firstRow = lookupRes.rows[0];
        if (firstRow === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }
        if (firstRow.table_id === null || firstRow.table_code === null || firstRow.table_status === null) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }

        const venue = {
          id: firstRow.venue_id,
          tenant_id: firstRow.tenant_id,
          default_locale: firstRow.default_locale,
          lat: firstRow.lat,
          lng: firstRow.lng,
          geofence_radius_m: firstRow.geofence_radius_m,
          session_join_mode: firstRow.session_join_mode,
        };
        const table = {
          id: firstRow.table_id,
          code: firstRow.table_code,
          status: firstRow.table_status,
        };

        let signatureValid = false;
        for (const row of lookupRes.rows) {
          if (row.key_version === null || row.secret_enc === null) {
            continue;
          }
          const plainSecret = decryptField(row.secret_enc, deps.env.QR_KEY_ENCRYPTION_KEY);
          if (verifyQrSignature(plainSecret, venue.id, table.id, row.key_version, k)) {
            signatureValid = true;
            break;
          }
        }

        if (!signatureValid) {
          await client.query(
            `INSERT INTO audit_logs (id, tenant_id, actor_type, action, entity, entity_id, after_json, ip, ua)
             VALUES ($1, $2, 'guest', 'qr.tamper_detected', 'table', $3, $4::jsonb, $5, $6)`,
            [
              uuidv7(),
              venue.tenant_id,
              table.id,
              JSON.stringify({ tableCode }),
              request.ip,
              request.headers['user-agent'] ?? null,
            ],
          );
          return { outcome: 'tampered' as const };
        }

        if (table.status === 'dirty' || table.status === 'blocked') {
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
            [
              uuidv7(),
              venue.tenant_id,
              venue.id,
              `venue:${venue.id}:floor`,
              JSON.stringify({ tableId: table.id, from: table.status, to: table.status }),
            ],
          );
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'This table is not ready yet; a server will be with you shortly.',
            details: { tableStatus: table.status },
          });
        }

        let geofenceWarning = false;
        if (
          geo !== undefined &&
          venue.lat !== null &&
          venue.lng !== null &&
          venue.geofence_radius_m !== null
        ) {
          const dist = haversineDistanceMeters(venue.lat, venue.lng, geo.lat, geo.lng);
          if (dist > venue.geofence_radius_m) {
            geofenceWarning = true;
          }
        }

        // Check existing guest cookie for resumption
        const existingCookie = request.cookies[activeGuestCookieName] ?? request.cookies['tf_guest'];
        let hadDifferentTableCookie = false;
        if (existingCookie !== undefined && existingCookie.length > 0) {
          try {
            const parsedGuest = await verifyGuestToken(existingCookie, deps.env.GUEST_SESSION_SECRET);
            if (parsedGuest.tableId === table.id) {
              const activeRes = await client.query<{ id: string; code: string }>(
                `SELECT id, code FROM table_sessions
                 WHERE id = $1 AND table_id = $2 AND status IN ('open', 'ordering', 'paying')
                 LIMIT 1`,
                [parsedGuest.sessionId, table.id],
              );
              const active = activeRes.rows[0];
              if (active !== undefined) {
                return {
                  outcome: 'joined' as const,
                  actor: parsedGuest,
                  reusedToken: existingCookie,
                  sessionCode: active.code,
                  joinMode: SessionJoinModeSchema.parse(venue.session_join_mode ?? 'open'),
                  geofenceWarning,
                  hadDifferentTableCookie: false,
                };
              }
            } else {
              hadDifferentTableCookie = true;
            }
          } catch {
            // Expired/stale cookie falls through to normal join/create
          }
        }

        const [recentClosedRes, scanDiversityRes] = await Promise.all([
          client.query<{ id: string }>(
            `SELECT id FROM table_sessions
             WHERE table_id = $1 AND status = 'closed' AND closed_at > NOW() - INTERVAL '120 seconds'
             LIMIT 1`,
            [table.id],
          ),
          client.query<{ distinct_devices: number }>(
            `SELECT COUNT(DISTINCT sp.device_fingerprint_hash)::int AS distinct_devices
             FROM session_participants sp
             JOIN table_sessions ts ON ts.id = sp.session_id
             WHERE ts.table_id = $1
               AND sp.joined_at > NOW() - INTERVAL '10 minutes'`,
            [table.id],
          ),
        ]);
        const hasRecentClosedSession = recentClosedRes.rows[0] !== undefined;
        const staleQrWarning = (scanDiversityRes.rows[0]?.distinct_devices ?? 0) >= 6;

        const joinMode = SessionJoinModeSchema.parse(
          geofenceWarning || hasRecentClosedSession || staleQrWarning
            ? 'staff_code'
            : (venue.session_join_mode ?? 'open'),
        );

        // Concurrency-safe creation via partial unique index + SAVEPOINT
        const newSessionId = uuidv7();
        const newSessionCode = generateFourCharCode();
        const hostParticipantId = uuidv7();
        let createdSession = false;

        await client.query('SAVEPOINT try_create_session');
        try {
          await client.query(
            `INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status, host_participant_id, locale, source)
             VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, 'qr')`,
            [
              newSessionId,
              venue.tenant_id,
              venue.id,
              table.id,
              newSessionCode,
              hostParticipantId,
              venue.default_locale,
            ],
          );
          await client.query('RELEASE SAVEPOINT try_create_session');
          createdSession = true;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT try_create_session');
          const pgCode =
            typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
          if (pgCode !== '23505') {
            throw err;
          }
        }

        if (createdSession) {
          const guestName = displayName ?? 'Guest 1';
          await client.query(
            `INSERT INTO session_participants (id, tenant_id, session_id, display_name, device_fingerprint_hash, is_host)
             VALUES ($1, $2, $3, $4, $5, true)`,
            [hostParticipantId, venue.tenant_id, newSessionId, guestName, fingerprintHash],
          );
          await client.query(
            `INSERT INTO carts (id, tenant_id, session_id, version, state)
             VALUES ($1, $2, $3, 1, 'active')`,
            [uuidv7(), venue.tenant_id, newSessionId],
          );
          await client.query(`UPDATE tables SET status = 'occupied', updated_at = NOW() WHERE id = $1`, [
            table.id,
          ]);
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'session.opened', $5::jsonb)`,
            [
              uuidv7(),
              venue.tenant_id,
              venue.id,
              `venue:${venue.id}:floor`,
              JSON.stringify({ sessionId: newSessionId, tableId: table.id, code: newSessionCode }),
            ],
          );

          const actor: GuestActor = GuestActorSchema.parse({
            kind: 'guest',
            tenantId: venue.tenant_id,
            venueId: venue.id,
            tableId: table.id,
            sessionId: newSessionId,
            participantId: hostParticipantId,
            isHost: true,
            displayName: guestName,
          });
          return {
            outcome: 'joined' as const,
            actor,
            sessionCode: newSessionCode,
            joinMode,
            geofenceWarning,
            hadDifferentTableCookie,
          };
        }

        // Active session already exists -> apply join mode
        const existingSessionRes = await client.query<{ id: string; code: string }>(
          `SELECT id, code FROM table_sessions
           WHERE table_id = $1 AND status IN ('open', 'ordering', 'paying')
           LIMIT 1`,
          [table.id],
        );
        const existingSession = existingSessionRes.rows[0];
        if (existingSession === undefined) {
          throw new AppError({
            code: ErrorCode.INTERNAL_ERROR,
            httpStatus: 500,
            message: 'Concurrent session lookup failed',
            retryable: true,
          });
        }

        if (joinMode === 'staff_code') {
          if (joinCode === undefined || joinCode.toUpperCase() !== existingSession.code.toUpperCase()) {
            return {
              outcome: 'requires_staff_code' as const,
              sessionId: existingSession.id,
              tableId: table.id,
              tableCode: table.code,
              sessionCode: existingSession.code,
              joinMode,
              geofenceWarning,
              hadDifferentTableCookie,
            };
          }
        }

        if (joinMode === 'host_approval') {
          const reqId = uuidv7();
          const reqName = displayName ?? 'New Guest';
          await client.query(
            `INSERT INTO session_join_requests (id, tenant_id, session_id, device_fingerprint_hash, display_name, status)
             VALUES ($1, $2, $3, $4, $5, 'pending')`,
            [reqId, venue.tenant_id, existingSession.id, fingerprintHash, reqName],
          );
          return {
            outcome: 'requires_host_approval' as const,
            sessionId: existingSession.id,
            tableId: table.id,
            tableCode: table.code,
            sessionCode: existingSession.code,
            joinMode,
            joinRequestId: reqId,
            geofenceWarning,
            hadDifferentTableCookie,
          };
        }

        // Open join (or valid staff_code supplied)
        const countRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM session_participants WHERE session_id = $1`,
          [existingSession.id],
        );
        const participantId = uuidv7();
        const guestName = displayName ?? `Guest ${(countRes.rows[0]?.cnt ?? 1) + 1}`;
        await client.query(
          `INSERT INTO session_participants (id, tenant_id, session_id, display_name, device_fingerprint_hash, is_host)
           VALUES ($1, $2, $3, $4, $5, false)`,
          [participantId, venue.tenant_id, existingSession.id, guestName, fingerprintHash],
        );
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'participant.joined', $5::jsonb)`,
          [
            uuidv7(),
            venue.tenant_id,
            venue.id,
            `session:${existingSession.id}`,
            JSON.stringify({ sessionId: existingSession.id, participantId, displayName: guestName }),
          ],
        );

        const actor: GuestActor = GuestActorSchema.parse({
          kind: 'guest',
          tenantId: venue.tenant_id,
          venueId: venue.id,
          tableId: table.id,
          sessionId: existingSession.id,
          participantId,
          isHost: false,
          displayName: guestName,
        });
        return {
          outcome: 'joined' as const,
          actor,
          sessionCode: existingSession.code,
          joinMode,
          geofenceWarning,
        };
      });

      if (resolved.outcome === 'tampered') {
        throw new AppError({
          code: ErrorCode.AUTH_FORBIDDEN,
          httpStatus: 403,
          message: 'Invalid table QR signature; please ask your server for assistance.',
        });
      }

      if (resolved.outcome === 'requires_staff_code') {
        if (resolved.hadDifferentTableCookie) {
          reply.clearCookie(activeGuestCookieName, {
            path: '/',
            ...(hasCookieDomain ? { domain: cookieDomain } : {}),
          });
        }
        return reply.code(202).send({
          status: 'requires_staff_code',
          sessionId: resolved.sessionId,
          tableId: resolved.tableId,
          tableCode: resolved.tableCode,
          sessionCode: '',
          joinMode: resolved.joinMode,
          geofenceWarning: resolved.geofenceWarning,
        });
      }

      if (resolved.outcome === 'requires_host_approval') {
        if (resolved.hadDifferentTableCookie) {
          reply.clearCookie(activeGuestCookieName, {
            path: '/',
            ...(hasCookieDomain ? { domain: cookieDomain } : {}),
          });
        }
        return reply.code(202).send({
          status: 'requires_host_approval',
          sessionId: resolved.sessionId,
          tableId: resolved.tableId,
          tableCode: resolved.tableCode,
          sessionCode: '',
          joinMode: resolved.joinMode,
          joinRequestId: resolved.joinRequestId,
          geofenceWarning: resolved.geofenceWarning,
        });
      }

      const guestToken =
        'reusedToken' in resolved && typeof resolved.reusedToken === 'string'
          ? resolved.reusedToken
          : await signGuestToken(resolved.actor, deps.env.GUEST_SESSION_SECRET);
      setGuestCookie(reply, isProd, guestToken, cookieDomain);
      return reply.code(200).send({
        status: 'joined',
        sessionId: resolved.actor.sessionId,
        tableId: resolved.actor.tableId,
        tableCode,
        sessionCode: resolved.sessionCode,
        joinMode: resolved.joinMode,
        participantId: resolved.actor.participantId,
        guestToken,
        geofenceWarning: resolved.geofenceWarning,
      });
    },
  );

  typed.post(
    '/v1/guest/sessions/:id/code',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Join an active session using its 4-char staff code',
        params: z.object({ id: UuidSchema }),
        body: JoinCodeVerifySchema,
        response: { 200: SessionResolveResponseSchema },
      },
    },
    async (request, reply) => {
      const fingerprintHash = sha256Hex(`${request.ip}|${request.headers['user-agent'] ?? 'ua'}`);
      const actor = await withSystemDb(deps.pool, async (client) => {
        const sRes = await client.query<{
          id: string;
          tenant_id: string;
          venue_id: string;
          table_id: string;
          table_code: string;
          code: string;
        }>(
          `SELECT ts.id, ts.tenant_id, ts.venue_id, ts.table_id, t.code AS table_code, ts.code
           FROM table_sessions ts
           JOIN tables t ON t.id = ts.table_id
           WHERE ts.id = $1 AND ts.status IN ('open', 'ordering', 'paying')
           LIMIT 1`,
          [request.params.id],
        );
        const session = sRes.rows[0];
        if (session === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Active session not found' });
        }
        if (session.code.toUpperCase() !== request.body.code.toUpperCase()) {
          throw new AppError({ code: ErrorCode.AUTH_INVALID_CREDENTIALS, httpStatus: 401, message: 'Invalid table code' });
        }

        const countRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM session_participants WHERE session_id = $1`,
          [session.id],
        );
        const participantId = uuidv7();
        const name = request.body.displayName ?? `Guest ${(countRes.rows[0]?.cnt ?? 1) + 1}`;
        await client.query(
          `INSERT INTO session_participants (id, tenant_id, session_id, display_name, device_fingerprint_hash, is_host)
           VALUES ($1, $2, $3, $4, $5, false)`,
          [participantId, session.tenant_id, session.id, name, fingerprintHash],
        );
        return {
          actor: GuestActorSchema.parse({
            kind: 'guest',
            tenantId: session.tenant_id,
            venueId: session.venue_id,
            tableId: session.table_id,
            sessionId: session.id,
            participantId,
            isHost: false,
            displayName: name,
          }),
          tableCode: session.table_code,
          sessionCode: session.code,
        };
      });

      const guestToken = await signGuestToken(actor.actor, deps.env.GUEST_SESSION_SECRET);
      setGuestCookie(reply, isProd, guestToken, cookieDomain);
      return {
        status: 'joined' as const,
        sessionId: actor.actor.sessionId,
        tableId: actor.actor.tableId,
        tableCode: actor.tableCode,
        sessionCode: actor.sessionCode,
        joinMode: 'staff_code' as const,
        participantId: actor.actor.participantId,
        guestToken,
      };
    },
  );

  typed.post(
    '/v1/guest/sessions/:id/join-requests',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Create a host-approval join request',
        params: z.object({ id: UuidSchema }),
        body: JoinRequestCreateSchema,
        response: { 201: z.object({ requestId: UuidSchema, status: z.literal('pending') }) },
      },
    },
    async (request, reply) => {
      const fingerprintHash = sha256Hex(`${request.ip}|${request.headers['user-agent'] ?? 'ua'}`);
      const requestId = uuidv7();
      await withSystemDb(deps.pool, async (client) => {
        const sRes = await client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM table_sessions WHERE id = $1 AND status IN ('open', 'ordering', 'paying') LIMIT 1`,
          [request.params.id],
        );
        const session = sRes.rows[0];
        if (session === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Active session not found' });
        }
        await client.query(
          `INSERT INTO session_join_requests (id, tenant_id, session_id, device_fingerprint_hash, display_name, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')`,
          [requestId, session.tenant_id, request.params.id, fingerprintHash, request.body.displayName],
        );
      });
      return reply.code(201).send({ requestId, status: 'pending' as const });
    },
  );

  typed.post(
    '/v1/guest/sessions/:id/join-requests/:reqId/approve',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Host approves or denies a pending join request',
        params: z.object({ id: UuidSchema, reqId: UuidSchema }),
        body: JoinRequestDecisionSchema,
        response: {
          200: z.object({
            status: z.enum(['approved', 'denied']),
            participantId: UuidSchema.nullable(),
            guestToken: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined || !guest.isHost || guest.sessionId !== request.params.id) {
        throw new AppError({
          code: ErrorCode.AUTH_FORBIDDEN,
          httpStatus: 403,
          message: 'Only the table host can approve join requests',
        });
      }

      const outcome = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const reqRes = await client.query<{
          id: string;
          display_name: string;
          device_fingerprint_hash: string;
          status: string;
        }>(
          `SELECT id, display_name, device_fingerprint_hash, status
           FROM session_join_requests
           WHERE id = $1 AND session_id = $2
           LIMIT 1`,
          [request.params.reqId, guest.sessionId],
        );
        const reqRow = reqRes.rows[0];
        if (reqRow === undefined || reqRow.status !== 'pending') {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Pending join request not found' });
        }

        const nextStatus = request.body.approve ? 'approved' : 'denied';
        await client.query(
          `UPDATE session_join_requests SET status = $2, resolved_at = NOW() WHERE id = $1`,
          [reqRow.id, nextStatus],
        );

        if (!request.body.approve) {
          return { status: 'denied' as const, participantActor: null };
        }

        const participantId = uuidv7();
        await client.query(
          `INSERT INTO session_participants (id, tenant_id, session_id, display_name, device_fingerprint_hash, is_host)
           VALUES ($1, $2, $3, $4, $5, false)`,
          [participantId, guest.tenantId, guest.sessionId, reqRow.display_name, reqRow.device_fingerprint_hash],
        );
        return {
          status: 'approved' as const,
          participantActor: GuestActorSchema.parse({
            kind: 'guest',
            tenantId: guest.tenantId,
            venueId: guest.venueId,
            tableId: guest.tableId,
            sessionId: guest.sessionId,
            participantId,
            isHost: false,
            displayName: reqRow.display_name,
          }),
        };
      });

      if (outcome.participantActor === null) {
        return { status: 'denied' as const, participantId: null, guestToken: null };
      }

      const token = await signGuestToken(outcome.participantActor, deps.env.GUEST_SESSION_SECRET);
      return {
        status: 'approved' as const,
        participantId: outcome.participantActor.participantId,
        guestToken: token,
      };
    },
  );

  typed.get(
    '/v1/guest/session',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Get current guest table session, participants, and cart state',
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const [sessionRes, participantsRes, tableRes, cartRes] = await Promise.all([
          client.query<{
            id: string;
            code: string;
            status: string;
            locale: string;
            version: number;
            opened_at: Date;
          }>(
            `SELECT id, code, status, locale, version, opened_at FROM table_sessions WHERE id = $1 LIMIT 1`,
            [guest.sessionId],
          ),
          client.query<{
            id: string;
            display_name: string;
            is_host: boolean;
            excluded_allergens: string[];
          }>(
            `SELECT id, display_name, is_host, excluded_allergens FROM session_participants WHERE session_id = $1 ORDER BY joined_at ASC`,
            [guest.sessionId],
          ),
          client.query<{ id: string; code: string; label: string; status: string }>(
            `SELECT id, code, label, status FROM tables WHERE id = $1 LIMIT 1`,
            [guest.tableId],
          ),
          client.query<{ id: string; version: number; state: string }>(
            `SELECT id, version, state FROM carts WHERE session_id = $1 AND state = 'active' LIMIT 1`,
            [guest.sessionId],
          ),
        ]);

        const session = sessionRes.rows[0];
        if (session === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Session not found' });
        }

        return {
          session: {
            id: session.id,
            code: session.code,
            status: session.status,
            locale: session.locale,
            version: session.version,
            openedAt: session.opened_at.toISOString(),
          },
          table: tableRes.rows[0] ?? null,
          currentParticipantId: guest.participantId,
          participants: participantsRes.rows,
          cart: cartRes.rows[0] ?? null,
        };
      });
    },
  );

  typed.patch(
    '/v1/guest/participant',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-sessions'],
        summary: 'Update current guest display name, locale, or allergen profile',
        body: ParticipantUpdateSchema,
        response: { 200: z.object({ updated: z.literal(true) }) },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
      }
      const b = request.body;

      await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        await client.query(
          `UPDATE session_participants SET
             display_name = COALESCE($2, display_name),
             excluded_allergens = COALESCE($3, excluded_allergens)
           WHERE id = $1`,
          [guest.participantId, b.displayName ?? null, b.excludedAllergens ?? null],
        );
        if (b.locale !== undefined) {
          await client.query(
            `UPDATE table_sessions SET locale = $2, updated_at = NOW() WHERE id = $1`,
            [guest.sessionId, b.locale],
          );
        }
      });

      return { updated: true as const };
    },
  );
}
