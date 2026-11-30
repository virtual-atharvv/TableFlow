import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AdminRewardCreateSchema,
  AdminWifiUpdateSchema,
  AppError,
  ErrorCode,
  type GameMode,
  type GameRoomView,
  GameRoomViewSchema,
  GuestGameCreateSchema,
  GuestGameMoveSchema,
  type GuestLoyaltySummary,
  GuestLoyaltyOptInSchema,
  GuestLoyaltySummarySchema,
  GuestRedeemResultSchema,
  type GuestWifiView,
  GuestWifiViewSchema,
  LeaderboardEntrySchema,
  Permission,
  RewardItemViewSchema,
  UuidSchema,
  uuidv7,
  WifiGateModeSchema,
  type ApiEnv,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import {
  type AnyGameMove,
  type AnyGameState,
  type GameType,
  getGameEngine,
  sanitizeGameStateForClient,
} from '@tableflow/games';
import { decryptField, encryptField, sha256Hex } from '../lib/crypto.js';
import type { RateLimiter } from '../lib/rate-limit.js';
import type { RedisManager } from '../lib/redis.js';
import { requireGuest, requireStaff } from '../plugins/auth.js';
import { markPlayerPresent } from '../realtime/game-presence.js';
import { syncAndLoadBill } from './billing-sync.js';

export interface EngagementRoutesDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
  readonly rateLimiter: RateLimiter;
  readonly redis: RedisManager;
}

async function resolveVenueIdForStaff(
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
  const res = await client.query<{ id: string }>(
    `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
  );
  const first = res.rows[0]?.id;
  if (first === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Venue not found',
    });
  }
  return first;
}

function buildWifiQrPayload(ssid: string, password: string, security: string, hidden: boolean): string {
  const secType = security === 'OPEN' ? 'nopass' : 'WPA';
  const esc = (s: string) => s.replaceAll('\\', '\\\\').replaceAll(';', '\\;').replaceAll(':', '\\:');
  return `WIFI:T:${secType};S:${esc(ssid)};P:${secType === 'nopass' ? '' : esc(password)};H:${hidden ? 'true' : 'false'};;`;
}

async function loadLoyaltySummary(
  client: pg.PoolClient,
  params: { readonly tenantId: string; readonly venueId: string; readonly participantId: string },
): Promise<GuestLoyaltySummary> {
  const rewardsRes = await client.query<{
    id: string;
    name: string;
    points_cost: number;
    type: 'free_item' | 'percent_off' | 'amount_off';
    value: number;
    stock: number | null;
    active: boolean;
  }>(
    `SELECT id, name, points_cost, type, value, stock, active
     FROM rewards
     WHERE active = true AND (venue_id IS NULL OR venue_id = $1)
     ORDER BY points_cost ASC, name ASC`,
    [params.venueId],
  );

  const partRes = await client.query<{ guest_profile_id: string | null }>(
    `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
    [params.participantId],
  );
  const profileId = partRes.rows[0]?.guest_profile_id ?? null;

  let pointsBalance = 0;
  let lifetimePoints = 0;
  let tier = 'bronze';
  let redemptions: GuestLoyaltySummary['redemptions'] = [];
  let ledger: GuestLoyaltySummary['ledger'] = [];

  if (profileId !== null) {
    const accRes = await client.query<{
      id: string;
      points_balance: number;
      lifetime_points: number;
      tier: string;
    }>(
      `SELECT id, points_balance, lifetime_points, tier
       FROM loyalty_accounts
       WHERE guest_profile_id = $1`,
      [profileId],
    );
    const acc = accRes.rows[0];
    if (acc !== undefined) {
      pointsBalance = acc.points_balance;
      lifetimePoints = acc.lifetime_points;
      tier = acc.tier;

      const redRes = await client.query<{
        id: string;
        reward_id: string;
        reward_name: string;
        code: string;
        status: string;
        created_at: Date;
      }>(
        `SELECT r.id, r.reward_id, rw.name AS reward_name, r.code, r.status, r.created_at
         FROM redemptions r
         JOIN rewards rw ON rw.id = r.reward_id
         WHERE r.account_id = $1
         ORDER BY r.created_at DESC
         LIMIT 20`,
        [acc.id],
      );
      redemptions = redRes.rows.map((r) => ({
        id: r.id,
        rewardId: r.reward_id,
        rewardName: r.reward_name,
        code: r.code,
        status: r.status,
        createdAt: r.created_at.toISOString(),
      }));

      const ledRes = await client.query<{
        id: string;
        delta: number;
        reason: string;
        ref_id: string;
        created_at: Date;
      }>(
        `SELECT id, delta, reason, ref_id, created_at
         FROM loyalty_ledger
         WHERE account_id = $1
         ORDER BY created_at DESC
         LIMIT 25`,
        [acc.id],
      );
      ledger = ledRes.rows.map((l) => ({
        id: l.id,
        delta: l.delta,
        reason: l.reason,
        refId: l.ref_id,
        createdAt: l.created_at.toISOString(),
      }));
    }
  }

  return {
    linked: profileId !== null,
    pointsBalance,
    lifetimePoints,
    tier,
    rewards: rewardsRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      pointsCost: r.points_cost,
      type: r.type,
      value: r.value,
      stock: r.stock,
      active: r.active,
    })),
    redemptions,
    ledger,
  };
}

async function buildGameRoomView(
  client: pg.PoolClient,
  roomId: string,
  pointsAwarded?: number,
): Promise<GameRoomView> {
  const roomRes = await client.query<{
    id: string;
    venue_id: string;
    game_type: GameType;
    status: string;
    finish_reason: 'normal' | 'forfeit' | 'abandoned' | null;
    disconnect_deadline_at: Date | null;
    valid_move_count: number;
    mode: GameMode;
    seed: number;
    state_snapshot: AnyGameState;
  }>(
    `SELECT id, venue_id, game_type, status, finish_reason, disconnect_deadline_at, valid_move_count, mode, seed, state_snapshot
     FROM game_rooms WHERE id = $1`,
    [roomId],
  );
  const room = roomRes.rows[0];
  if (room === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Game room not found',
    });
  }

  const playersRes = await client.query<{
    participant_id: string;
    table_id: string;
    score: number;
    result: string | null;
    disconnected_at: Date | null;
    disconnect_deadline_at: Date | null;
  }>(
    `SELECT participant_id, table_id, score, result, disconnected_at, disconnect_deadline_at
     FROM game_players WHERE room_id = $1 ORDER BY id ASC`,
    [roomId],
  );

  return {
    id: room.id,
    venueId: room.venue_id,
    gameType: room.game_type,
    status: room.status,
    finishReason: room.finish_reason,
    disconnectDeadlineAt:
      room.disconnect_deadline_at !== null ? room.disconnect_deadline_at.toISOString() : null,
    validMoveCount: room.valid_move_count,
    mode: room.mode,
    seed: room.seed,
    players: playersRes.rows.map((p) => ({
      participantId: p.participant_id,
      tableId: p.table_id,
      score: p.score,
      result: p.result,
      disconnectedAt: p.disconnected_at !== null ? p.disconnected_at.toISOString() : null,
      disconnectDeadlineAt:
        p.disconnect_deadline_at !== null ? p.disconnect_deadline_at.toISOString() : null,
    })),
    state: sanitizeGameStateForClient(room.state_snapshot) as Record<string, unknown>,
    ...(pointsAwarded !== undefined ? { pointsAwarded } : {}),
  };
}

export function registerEngagementRoutes(app: FastifyInstance, deps: EngagementRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // Wi-Fi Gating & Admin Config
  // -------------------------------------------------------------------------

  typed.get(
    '/v1/guest/wifi',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-engagement'],
        summary: 'Load guest Wi-Fi credentials respecting venue wifi_gate rule',
        response: { 200: GuestWifiViewSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const res = await client.query<{
          wifi_gate: string;
          ssid: string | null;
          password_enc: string | null;
          security: string | null;
          hidden: boolean | null;
          qr_payload: string | null;
        }>(
          `SELECT vs.wifi_gate, w.ssid, w.password_enc, w.security, w.hidden, w.qr_payload
           FROM venue_settings vs
           LEFT JOIN wifi_configs w ON w.venue_id = vs.venue_id
           WHERE vs.venue_id = $1`,
          [guest.venueId],
        );
        const row = res.rows[0];
        const gateMode = WifiGateModeSchema.catch('after_first_order').parse(row?.wifi_gate);
        if (row === undefined || row.ssid === null || row.password_enc === null) {
          return {
            configured: false,
            unlocked: false,
            gateMode,
            unlockReason: 'Wi-Fi is not configured for this venue.',
            ssid: null,
            password: null,
            security: null,
            hidden: false,
            qrPayload: null,
          } satisfies GuestWifiView;
        }

        let unlocked = gateMode === 'always';
        let unlockReason: string | null = null;
        if (gateMode === 'after_first_order') {
          const ordRes = await client.query<{ id: string }>(
            `SELECT id FROM orders WHERE session_id = $1 AND status NOT IN ('rejected', 'cancelled') LIMIT 1`,
            [guest.sessionId],
          );
          unlocked = ordRes.rows.length > 0;
          if (!unlocked) {
            unlockReason = 'Place your first order to unlock guest Wi-Fi.';
          }
        } else if (gateMode === 'after_payment') {
          const payRes = await client.query<{ id: string }>(
            `SELECT p.id FROM payments p JOIN bills b ON b.id = p.bill_id
             WHERE b.session_id = $1 AND p.status IN ('captured', 'partially_refunded') LIMIT 1`,
            [guest.sessionId],
          );
          unlocked = payRes.rows.length > 0;
          if (!unlocked) {
            unlockReason = 'Complete payment at your table to unlock guest Wi-Fi.';
          }
        }

        if (!unlocked) {
          return {
            configured: true,
            unlocked: false,
            gateMode,
            unlockReason,
            ssid: null,
            password: null,
            security: row.security,
            hidden: row.hidden ?? false,
            qrPayload: null,
          } satisfies GuestWifiView;
        }

        const password = decryptField(row.password_enc, deps.env.DATA_ENCRYPTION_KEY);
        return {
          configured: true,
          unlocked: true,
          gateMode,
          unlockReason: null,
          ssid: row.ssid,
          password,
          security: row.security ?? 'WPA2',
          hidden: row.hidden ?? false,
          qrPayload: row.qr_payload ?? buildWifiQrPayload(row.ssid, password, row.security ?? 'WPA2', row.hidden ?? false),
        } satisfies GuestWifiView;
      });
    },
  );

  typed.put(
    '/v1/admin/wifi',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.SETTINGS_EDIT] } },
      schema: {
        tags: ['admin'],
        summary: 'Update venue guest Wi-Fi credentials and gate policy',
        body: AdminWifiUpdateSchema,
        response: {
          200: z.object({
            venueId: UuidSchema,
            ssid: z.string(),
            security: z.string(),
            hidden: z.boolean(),
            rotateEveryDays: z.number().int(),
            gateMode: WifiGateModeSchema,
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.body.venueId);
        const encPass = encryptField(request.body.password, deps.env.DATA_ENCRYPTION_KEY);
        const qrPayload = buildWifiQrPayload(
          request.body.ssid,
          request.body.password,
          request.body.security,
          request.body.hidden,
        );

        await client.query(
          `INSERT INTO wifi_configs (id, tenant_id, venue_id, ssid, password_enc, security, hidden, qr_payload, rotate_every_days)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (venue_id) DO UPDATE
             SET ssid = EXCLUDED.ssid,
                 password_enc = EXCLUDED.password_enc,
                 security = EXCLUDED.security,
                 hidden = EXCLUDED.hidden,
                 qr_payload = EXCLUDED.qr_payload,
                 rotate_every_days = EXCLUDED.rotate_every_days,
                 updated_at = NOW()`,
          [
            uuidv7(),
            actor.tenantId,
            venueId,
            request.body.ssid,
            encPass,
            request.body.security,
            request.body.hidden,
            qrPayload,
            request.body.rotateEveryDays,
          ],
        );

        let gateMode = request.body.gateMode;
        if (gateMode !== undefined) {
          await client.query(
            `UPDATE venue_settings SET wifi_gate = $2, updated_at = NOW() WHERE venue_id = $1`,
            [venueId, gateMode],
          );
        } else {
          const vs = await client.query<{ wifi_gate: string }>(
            `SELECT wifi_gate FROM venue_settings WHERE venue_id = $1`,
            [venueId],
          );
          gateMode = WifiGateModeSchema.catch('after_first_order').parse(vs.rows[0]?.wifi_gate);
        }

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
           VALUES ($1, $2, $3, 'user', 'wifi.update', 'wifi_config', $4, $5)`,
          [uuidv7(), actor.tenantId, actor.userId, venueId, request.ip],
        );

        return {
          venueId,
          ssid: request.body.ssid,
          security: request.body.security,
          hidden: request.body.hidden,
          rotateEveryDays: request.body.rotateEveryDays,
          gateMode,
        };
      });
    },
  );

  // -------------------------------------------------------------------------
  // Loyalty & Rewards
  // -------------------------------------------------------------------------

  typed.get(
    '/v1/guest/rewards',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-engagement'],
        summary: 'Load guest loyalty points wallet, ledger, and reward catalog',
        response: { 200: GuestLoyaltySummarySchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, (client) =>
        loadLoyaltySummary(client, {
          tenantId: guest.tenantId,
          venueId: guest.venueId,
          participantId: guest.participantId,
        }),
      );
    },
  );

  typed.post(
    '/v1/guest/loyalty/opt-in',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-engagement'],
        summary: 'Link guest email/phone to loyalty wallet and credit one-time welcome bonus',
        body: GuestLoyaltyOptInSchema,
        response: { 200: GuestLoyaltySummarySchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      const normEmail = request.body.email?.trim().toLowerCase();
      const normPhone = request.body.phone?.trim();
      if (normEmail === undefined && normPhone === undefined) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Provide an email address or phone number to save your points',
        });
      }

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const emailBlind = normEmail !== undefined ? sha256Hex(`${guest.tenantId}:${normEmail}`) : null;
        const phoneBlind = normPhone !== undefined ? sha256Hex(`${guest.tenantId}:${normPhone}`) : null;

        let profileId: string | undefined;
        if (emailBlind !== null) {
          const r = await client.query<{ id: string }>(
            `SELECT id FROM guest_profiles WHERE email_blind_index = $1 LIMIT 1`,
            [emailBlind],
          );
          profileId = r.rows[0]?.id;
        }
        if (profileId === undefined && phoneBlind !== null) {
          const r = await client.query<{ id: string }>(
            `SELECT id FROM guest_profiles WHERE phone_blind_index = $1 LIMIT 1`,
            [phoneBlind],
          );
          profileId = r.rows[0]?.id;
        }

        const emailEnc =
          normEmail !== undefined ? encryptField(normEmail, deps.env.DATA_ENCRYPTION_KEY) : null;
        const phoneEnc =
          normPhone !== undefined ? encryptField(normPhone, deps.env.DATA_ENCRYPTION_KEY) : null;

        if (profileId === undefined) {
          profileId = uuidv7();
          await client.query(
            `INSERT INTO guest_profiles (
               id, tenant_id, email_enc, email_blind_index, phone_enc, phone_blind_index, marketing_consent
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              profileId,
              guest.tenantId,
              emailEnc,
              emailBlind,
              phoneEnc,
              phoneBlind,
              request.body.marketingConsent,
            ],
          );
        } else {
          await client.query(
            `UPDATE guest_profiles
             SET email_enc = COALESCE($2, email_enc),
                 email_blind_index = COALESCE($3, email_blind_index),
                 phone_enc = COALESCE($4, phone_enc),
                 phone_blind_index = COALESCE($5, phone_blind_index),
                 marketing_consent = marketing_consent OR $6,
                 updated_at = NOW()
             WHERE id = $1`,
            [profileId, emailEnc, emailBlind, phoneEnc, phoneBlind, request.body.marketingConsent],
          );
        }

        await client.query(
          `UPDATE session_participants SET guest_profile_id = $2 WHERE id = $1`,
          [guest.participantId, profileId],
        );

        let accountId: string;
        const accRes = await client.query<{ id: string }>(
          `SELECT id FROM loyalty_accounts WHERE guest_profile_id = $1`,
          [profileId],
        );
        if (accRes.rows[0] !== undefined) {
          accountId = accRes.rows[0].id;
        } else {
          accountId = uuidv7();
          await client.query(
            `INSERT INTO loyalty_accounts (id, tenant_id, guest_profile_id)
             VALUES ($1, $2, $3)`,
            [accountId, guest.tenantId, profileId],
          );
        }

        const bonus = await client.query<{ id: string }>(
          `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id)
           VALUES ($1, $2, $3, 100, 'welcome_bonus', $4)
           ON CONFLICT (account_id, reason, ref_id) DO NOTHING
           RETURNING id`,
          [uuidv7(), guest.tenantId, accountId, profileId],
        );
        if (bonus.rows[0] !== undefined) {
          const upd = await client.query<{ points_balance: number }>(
            `UPDATE loyalty_accounts
             SET points_balance = points_balance + 100,
                 lifetime_points = lifetime_points + 100,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING points_balance`,
            [accountId],
          );
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'reward.points_changed', $5::jsonb)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              `session:${guest.sessionId}`,
              JSON.stringify({
                accountId,
                delta: 100,
                balance: upd.rows[0]?.points_balance ?? 100,
                reason: 'welcome_bonus',
              }),
            ],
          );
        }

        return loadLoyaltySummary(client, {
          tenantId: guest.tenantId,
          venueId: guest.venueId,
          participantId: guest.participantId,
        });
      });
    },
  );

  typed.post(
    '/v1/guest/rewards/:id/redeem',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-engagement'],
        summary: 'Redeem loyalty points for a reward code and auto-discount active session bill if applicable',
        params: z.object({ id: UuidSchema }),
        response: { 200: GuestRedeemResultSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const partRes = await client.query<{ guest_profile_id: string | null }>(
          `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
          [guest.participantId],
        );
        const profileId = partRes.rows[0]?.guest_profile_id;
        if (profileId === null || profileId === undefined) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'Link your email or phone to your loyalty wallet before redeeming',
          });
        }

        const rwRes = await client.query<{
          id: string;
          venue_id: string | null;
          name: string;
          points_cost: number;
          type: 'free_item' | 'percent_off' | 'amount_off';
          value: number;
          stock: number | null;
          active: boolean;
        }>(`SELECT id, venue_id, name, points_cost, type, value, stock, active FROM rewards WHERE id = $1 FOR UPDATE`, [
          request.params.id,
        ]);
        const reward = rwRes.rows[0];
        if (
          reward === undefined ||
          !reward.active ||
          (reward.venue_id !== null && reward.venue_id !== guest.venueId)
        ) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Reward not available' });
        }
        if (reward.stock !== null && reward.stock <= 0) {
          throw new AppError({ code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE, httpStatus: 409, message: 'Reward out of stock' });
        }

        const accRes = await client.query<{ id: string; points_balance: number }>(
          `SELECT id, points_balance FROM loyalty_accounts WHERE guest_profile_id = $1 FOR UPDATE`,
          [profileId],
        );
        const account = accRes.rows[0];
        if (account === undefined || account.points_balance < reward.points_cost) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `Not enough loyalty points (need ${reward.points_cost})`,
          });
        }

        // Per-session fraud guard: max 3 redemptions per 30 min window per account
        const recentCount = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM redemptions
           WHERE account_id = $1 AND created_at >= NOW() - INTERVAL '30 minutes'`,
          [account.id],
        );
        if ((recentCount.rows[0]?.cnt ?? 0) >= 3) {
          throw new AppError({
            code: ErrorCode.RATE_LIMIT_EXCEEDED,
            httpStatus: 429,
            message: 'Maximum redemptions reached for this dining session',
          });
        }

        const redemptionId = uuidv7();
        const code = `RWD-${redemptionId.slice(-6).toUpperCase()}`;

        if (reward.stock !== null) {
          await client.query(`UPDATE rewards SET stock = stock - 1, updated_at = NOW() WHERE id = $1`, [
            reward.id,
          ]);
        }

        await client.query(
          `INSERT INTO redemptions (id, tenant_id, account_id, reward_id, code, status)
           VALUES ($1, $2, $3, $4, $5, 'issued')`,
          [redemptionId, guest.tenantId, account.id, reward.id, code],
        );

        await client.query(
          `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id)
           VALUES ($1, $2, $3, $4, 'redeem', $5)`,
          [uuidv7(), guest.tenantId, account.id, -reward.points_cost, redemptionId],
        );

        const updAcc = await client.query<{ points_balance: number }>(
          `UPDATE loyalty_accounts
           SET points_balance = points_balance - $2, updated_at = NOW()
           WHERE id = $1
           RETURNING points_balance`,
          [account.id, reward.points_cost],
        );

        // Apply discount to active unpaid bill if present cleanly
        let appliedBillId: string | null = null;
        let discountAppliedMinor = 0;
        const synced = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: true });
        if (synced.bill.balanceMinor > 0 && synced.bill.status !== 'void') {
          const targetDiscount =
            reward.type === 'percent_off'
              ? Math.round((synced.bill.subtotalMinor * reward.value) / 10000)
              : reward.value;
          const clamped = Math.min(synced.bill.balanceMinor, Math.max(0, targetDiscount));
          if (clamped > 0) {
            await client.query(
              `INSERT INTO bill_adjustments (id, tenant_id, bill_id, kind, amount_minor, reason, applied_by_user_id)
               VALUES ($1, $2, $3, 'discount', $4, $5, $6)`,
              [
                uuidv7(),
                guest.tenantId,
                synced.bill.id,
                clamped,
                `Loyalty reward ${code}: ${reward.name}`,
                guest.participantId,
              ],
            );
            await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: true });
            await client.query(
              `UPDATE redemptions SET status = 'applied', applied_bill_id = $2 WHERE id = $1`,
              [redemptionId, synced.bill.id],
            );
            appliedBillId = synced.bill.id;
            discountAppliedMinor = clamped;
          }
        }

        const newBalance = updAcc.rows[0]?.points_balance ?? 0;
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'reward.points_changed', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            JSON.stringify({
              accountId: account.id,
              delta: -reward.points_cost,
              balance: newBalance,
              reason: 'redeem',
            }),
          ],
        );

        return {
          redemptionId,
          code,
          rewardName: reward.name,
          pointsSpent: reward.points_cost,
          pointsBalance: newBalance,
          appliedBillId,
          discountAppliedMinor,
        };
      });
    },
  );

  typed.post(
    '/v1/admin/rewards',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin'],
        summary: 'Create a loyalty reward item',
        body: AdminRewardCreateSchema,
        response: { 201: RewardItemViewSchema },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { message: 'Signed-in staff required' });
      const created = await withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.body.venueId);
        const id = uuidv7();
        await client.query(
          `INSERT INTO rewards (id, tenant_id, venue_id, name, points_cost, type, value, stock, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)`,
          [
            id,
            actor.tenantId,
            venueId,
            request.body.name,
            request.body.pointsCost,
            request.body.type,
            request.body.value,
            request.body.stock ?? null,
          ],
        );
        return {
          id,
          name: request.body.name,
          pointsCost: request.body.pointsCost,
          type: request.body.type,
          value: request.body.value,
          stock: request.body.stock ?? null,
          active: true,
        };
      });
      return reply.code(201).send(created);
    },
  );

  // -------------------------------------------------------------------------
  // Deterministic Multiplayer & Solo Table Games + Leaderboards
  // -------------------------------------------------------------------------

  typed.get(
    '/v1/guest/games/rooms',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'List joinable lobbies and active game rooms for guest session/venue',
        response: { 200: z.object({ rooms: z.array(GameRoomViewSchema) }) },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT DISTINCT gr.id
           FROM game_rooms gr
           LEFT JOIN game_players gp ON gp.room_id = gr.id
           WHERE gr.venue_id = $1
             AND (
               gp.participant_id = $2
               OR (gr.status = 'lobby' AND gr.mode = 'cross_table')
               OR (gr.status = 'lobby' AND gr.mode = 'table' AND gp.table_id = $3)
             )
           ORDER BY gr.id DESC
           LIMIT 25`,
          [guest.venueId, guest.participantId, guest.tableId],
        );
        const rooms: GameRoomView[] = [];
        for (const row of res.rows) {
          rooms.push(await buildGameRoomView(client, row.id));
        }
        return { rooms };
      });
    },
  );

  typed.post(
    '/v1/guest/games/rooms',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'Create a solo, table, or cross-table deterministic game room',
        body: GuestGameCreateSchema,
        response: { 201: GameRoomViewSchema },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request);

      const roomView = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const roomId = uuidv7();
        const seed = randomInt(1, 2_000_000_000);
        const engine = getGameEngine(request.body.gameType);
        const initialState = engine.init(seed, [guest.participantId]);
        const initialStatus = request.body.mode === 'solo' ? 'active' : 'lobby';

        await client.query(
          `INSERT INTO game_rooms (id, tenant_id, venue_id, game_type, status, mode, seed, state_snapshot)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
          [
            roomId,
            guest.tenantId,
            guest.venueId,
            request.body.gameType,
            initialStatus,
            request.body.mode,
            seed,
            JSON.stringify(initialState),
          ],
        );

        await client.query(
          `INSERT INTO game_players (id, tenant_id, room_id, participant_id, table_id, score)
           VALUES ($1, $2, $3, $4, $5, 0)`,
          [uuidv7(), guest.tenantId, roomId, guest.participantId, guest.tableId],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'game.lobby', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `game:${roomId}`,
            JSON.stringify({ roomId, gameType: request.body.gameType }),
          ],
        );

        return buildGameRoomView(client, roomId);
      });

      return reply.code(201).send(roomView);
    },
  );

  typed.post(
    '/v1/guest/games/:roomId/join',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'Join an existing table or cross-table game lobby',
        params: z.object({ roomId: UuidSchema }),
        response: { 200: GameRoomViewSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      const joinOutcome = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const roomRes = await client.query<{
          id: string;
          venue_id: string;
          game_type: GameType;
          status: string;
          mode: GameMode;
          seed: number;
        }>(`SELECT id, venue_id, game_type, status, mode, seed FROM game_rooms WHERE id = $1 FOR UPDATE`, [
          request.params.roomId,
        ]);
        const room = roomRes.rows[0];
        if (room === undefined || room.venue_id !== guest.venueId) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Game room not found' });
        }

        const playersRes = await client.query<{ participant_id: string; table_id: string }>(
          `SELECT participant_id, table_id FROM game_players WHERE room_id = $1 ORDER BY id ASC`,
          [room.id],
        );
        const alreadyIn = playersRes.rows.some((p) => p.participant_id === guest.participantId);
        if (alreadyIn) {
          return { view: await buildGameRoomView(client, room.id), nextPlayerIds: [guest.participantId], active: room.status === 'active' };
        }

        if (room.status !== 'lobby') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Game match already in progress or finished',
          });
        }
        if (room.mode === 'table' && playersRes.rows.some((p) => p.table_id !== guest.tableId)) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'This game room is restricted to a single table',
          });
        }
        const maxPlayers = room.game_type === 'connect4' || room.game_type === 'tictactoe' ? 2 : 6;
        if (playersRes.rows.length >= maxPlayers) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Game room is full',
          });
        }

        await client.query(
          `INSERT INTO game_players (id, tenant_id, room_id, participant_id, table_id, score)
           VALUES ($1, $2, $3, $4, $5, 0)`,
          [uuidv7(), guest.tenantId, room.id, guest.participantId, guest.tableId],
        );

        const nextPlayerIds = [...playersRes.rows.map((p) => p.participant_id), guest.participantId];
        const engine = getGameEngine(room.game_type);
        const freshState = engine.init(room.seed, nextPlayerIds);

        await client.query(
          `UPDATE game_rooms SET status = 'active', state_snapshot = $2::jsonb, updated_at = NOW() WHERE id = $1`,
          [room.id, JSON.stringify(freshState)],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'game.state', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `game:${room.id}`,
            JSON.stringify({ roomId: room.id, turn: 0, event: 'started' }),
          ],
        );

        const view = await buildGameRoomView(client, room.id);
        return { view, nextPlayerIds, active: true };
      });

      if (joinOutcome.active) {
        await Promise.all(
          joinOutcome.nextPlayerIds.map((pid) =>
            markPlayerPresent(deps.pool, deps.redis, {
              roomId: joinOutcome.view.id,
              participantId: pid,
              forfeitMs: deps.env.GAME_FORFEIT_MS,
              graceTtlMs: deps.env.GAME_FORFEIT_MS,
            }).catch(() => false),
          ),
        );
      }

      return joinOutcome.view;
    },
  );

  typed.get(
    '/v1/guest/games/:roomId',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'Load current game snapshot (used on initial load & reconnect resync)',
        params: z.object({ roomId: UuidSchema }),
        response: { 200: GameRoomViewSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      const initial = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const view = await buildGameRoomView(client, request.params.roomId);
        if (view.venueId !== guest.venueId) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Game room not found',
          });
        }
        const isParticipant = view.players.some((p) => p.participantId === guest.participantId);
        const sameTableLobby =
          view.mode === 'table' &&
          view.status === 'lobby' &&
          view.players.some((p) => p.tableId === guest.tableId);
        const crossTableLobby = view.mode === 'cross_table' && view.status === 'lobby';
        if (!isParticipant && !sameTableLobby && !crossTableLobby) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'This game room is restricted to its participants or table',
          });
        }
        return { view, isParticipant };
      });

      if (initial.isParticipant && initial.view.status === 'active' && initial.view.mode !== 'solo') {
        const cleared = await markPlayerPresent(deps.pool, deps.redis, {
          roomId: initial.view.id,
          participantId: guest.participantId,
          forfeitMs: deps.env.GAME_FORFEIT_MS,
        }).catch(() => false);
        if (cleared) {
          return withTenantDb(deps.pool, guest.tenantId, (client) =>
            buildGameRoomView(client, request.params.roomId),
          );
        }
      }
      return initial.view;
    },
  );

  typed.post(
    '/v1/guest/games/:roomId/move',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'Validate & apply server-authoritative game move cleanly',
        params: z.object({ roomId: UuidSchema }),
        body: GuestGameMoveSchema,
        response: { 200: GameRoomViewSchema },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request);

      const limit = await deps.rateLimiter.consume(`game_move:${request.params.roomId}`, {
        limit: 10,
        windowSeconds: 1,
      });
      if (!limit.allowed) {
        reply.header('Retry-After', String(limit.retryAfterSeconds));
        throw new AppError({
          code: ErrorCode.RATE_LIMIT_EXCEEDED,
          httpStatus: 429,
          message: 'Too many game moves per second',
          details: { retryAfterSeconds: limit.retryAfterSeconds },
        });
      }

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const roomRes = await client.query<{
          id: string;
          venue_id: string;
          game_type: GameType;
          status: string;
          state_snapshot: AnyGameState;
        }>(`SELECT id, venue_id, game_type, status, state_snapshot FROM game_rooms WHERE id = $1 FOR UPDATE`, [
          request.params.roomId,
        ]);
        const room = roomRes.rows[0];
        if (room === undefined || room.venue_id !== guest.venueId) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Game room not found' });
        }
        const memberRes = await client.query<{ participant_id: string }>(
          `SELECT participant_id FROM game_players WHERE room_id = $1 AND participant_id = $2 LIMIT 1`,
          [room.id, guest.participantId],
        );
        if (memberRes.rows[0] === undefined) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'You are not a participant in this game room',
          });
        }
        if (room.status === 'finished' || room.status === 'abandoned') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: room.status === 'abandoned' ? 'Game abandoned' : 'Game finished',
          });
        }

        const engine = getGameEngine(room.game_type);
        const res = engine.applyMove(
          room.state_snapshot,
          guest.participantId,
          request.body.move as unknown as AnyGameMove,
        );
        if (!res.ok) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: res.reason ?? 'Illegal move',
          });
        }

        const finished = engine.isFinished(res.state);
        const winnerId = 'winnerId' in res.state ? res.state.winnerId : null;
        const scores = res.state.scores;

        await client.query(
          `UPDATE game_rooms
           SET state_snapshot = $2::jsonb,
               status = $3,
               finish_reason = $4,
               disconnect_deadline_at = CASE WHEN $3 = 'finished' THEN NULL ELSE disconnect_deadline_at END,
               valid_move_count = valid_move_count + 1,
               updated_at = NOW()
           WHERE id = $1`,
          [room.id, JSON.stringify(res.state), finished ? 'finished' : 'active', finished ? 'normal' : null],
        );

        for (const [pid, score] of Object.entries(scores)) {
          const resultStr = !finished
            ? null
            : winnerId === null
              ? 'draw'
              : winnerId === pid
                ? 'win'
                : 'loss';
          await client.query(
            `UPDATE game_players SET score = $3, result = $4 WHERE room_id = $1 AND participant_id = $2`,
            [room.id, pid, score, resultStr],
          );
        }

        const turnNo =
          res.state.kind === 'memory'
            ? res.state.movesCount
            : res.state.kind === 'trivia'
              ? res.state.currentRound
              : res.state.moveCount;
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'game.state', $5::jsonb)`,
          [uuidv7(), guest.tenantId, guest.venueId, `game:${room.id}`, JSON.stringify({ roomId: room.id, turn: turnNo })],
        );

        let pointsAwarded = 0;
        if (finished) {
          // Record daily leaderboard entry using anonymous Table code (parental/privacy safe)
          const topPid = winnerId ?? guest.participantId;
          const tblRes = await client.query<{ code: string; guest_profile_id: string | null }>(
            `SELECT t.code, sp.guest_profile_id
             FROM session_participants sp
             JOIN table_sessions s ON s.id = sp.session_id
             JOIN tables t ON t.id = s.table_id
             WHERE sp.id = $1`,
            [topPid],
          );
          const period = `daily:${new Date().toISOString().slice(0, 10)}`;
          const topScore = scores[topPid] ?? 0;
          await client.query(
            `INSERT INTO leaderboards (id, tenant_id, venue_id, game_type, period, participant_label, score)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              room.game_type,
              period,
              `Table ${tblRes.rows[0]?.code ?? 'G'}`,
              topScore,
            ],
          );

          // Award up to 30 pts for winning (capped at 3 wins/day per loyalty account)
          const winProfile = winnerId !== null ? tblRes.rows[0]?.guest_profile_id ?? null : null;
          if (winProfile !== null) {
            const accRes = await client.query<{ id: string }>(
              `SELECT id FROM loyalty_accounts WHERE guest_profile_id = $1`,
              [winProfile],
            );
            const accId = accRes.rows[0]?.id;
            if (accId !== undefined) {
              const capRes = await client.query<{ cnt: number }>(
                `SELECT COUNT(*)::int AS cnt FROM loyalty_ledger
                 WHERE account_id = $1 AND reason IN ('game_win', 'game_forfeit_win') AND created_at > NOW() - INTERVAL '1 day'`,
                [accId],
              );
              if ((capRes.rows[0]?.cnt ?? 0) < 3) {
                const led = await client.query<{ id: string }>(
                  `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id)
                   VALUES ($1, $2, $3, 30, 'game_win', $4)
                   ON CONFLICT (account_id, reason, ref_id) DO NOTHING
                   RETURNING id`,
                  [uuidv7(), guest.tenantId, accId, room.id],
                );
                if (led.rows[0] !== undefined) {
                  pointsAwarded = 30;
                  await client.query(
                    `UPDATE loyalty_accounts
                     SET points_balance = points_balance + 30,
                         lifetime_points = lifetime_points + 30,
                         updated_at = NOW()
                     WHERE id = $1`,
                    [accId],
                  );
                }
              }
            }
          }

          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'game.finished', $5::jsonb)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              `game:${room.id}`,
              JSON.stringify({
                roomId: room.id,
                winnerParticipantId: winnerId,
                reason: 'normal',
                pointsAwarded,
              }),
            ],
          );
        }

        return buildGameRoomView(client, room.id, pointsAwarded);
      });
    },
  );

  typed.get(
    '/v1/guest/games/leaderboard',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-games'],
        summary: 'Top game scores for venue today',
        response: { 200: z.object({ entries: z.array(LeaderboardEntrySchema) }) },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const rows = await client.query<{
          id: string;
          game_type: string;
          period: string;
          participant_label: string;
          score: number;
        }>(
          `SELECT id, game_type, period, participant_label, score
           FROM leaderboards
           WHERE venue_id = $1
           ORDER BY score DESC, id DESC
           LIMIT 25`,
          [guest.venueId],
        );
        return {
          entries: rows.rows.map((r) => ({
            id: r.id,
            gameType: r.game_type,
            period: r.period,
            participantLabel: r.participant_label,
            score: r.score,
          })),
        };
      });
    },
  );

  typed.get(
    '/v1/public/venues/:slug/leaderboard',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['public'],
        summary: 'Public venue game leaderboard for optional venue TV display',
        params: z.object({ slug: z.string().min(1).max(80) }),
        response: { 200: z.object({ entries: z.array(LeaderboardEntrySchema) }) },
      },
    },
    async (request) => {
      return withSystemDb(deps.pool, async (client) => {
        const rows = await client.query<{
          id: string;
          game_type: string;
          period: string;
          participant_label: string;
          score: number;
        }>(
          `SELECT l.id, l.game_type, l.period, l.participant_label, l.score
           FROM leaderboards l
           JOIN venues v ON v.id = l.venue_id
           WHERE v.slug = $1
           ORDER BY l.score DESC, l.id DESC
           LIMIT 25`,
          [request.params.slug],
        );
        return {
          entries: rows.rows.map((r) => ({
            id: r.id,
            gameType: r.game_type,
            period: r.period,
            participantLabel: r.participant_label,
            score: r.score,
          })),
        };
      });
    },
  );
}
