import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  AuthTokenResponseSchema,
  ErrorCode,
  getPermissionsForRole,
  LoginRequestSchema,
  PinLoginRequestSchema,
  RoleSchema,
  StaffActorSchema,
  TotpVerifyRequestSchema,
  uuidv7,
  type ApiEnv,
  type StaffActor,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import {
  decryptField,
  encryptField,
  generateOpaqueToken,
  generateTotpSecret,
  hashSecret,
  sha256Hex,
  signAccessToken,
  verifySecret,
  verifyTotpCode,
} from '../lib/crypto.js';
import type { RateLimiter } from '../lib/rate-limit.js';

const ACCESS_TTL_SECONDS = 900; // 15 min (§5.4)
const PIN_ACCESS_TTL_SECONDS = 8 * 3600; // 8 h (§5.4)
const REFRESH_TTL_DAYS = 30;

function refreshCookieName(env: ApiEnv): string {
  const hasDomain = env.COOKIE_DOMAIN !== undefined && env.COOKIE_DOMAIN.length > 0;
  return env.NODE_ENV === 'production' && !hasDomain ? '__Host-tf_refresh' : 'tf_refresh';
}

function setRefreshCookie(reply: FastifyReply, env: ApiEnv, rawRefreshToken: string): void {
  reply.setCookie(refreshCookieName(env), rawRefreshToken, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    ...(env.COOKIE_DOMAIN !== undefined && env.COOKIE_DOMAIN.length > 0
      ? { domain: env.COOKIE_DOMAIN }
      : {}),
    maxAge: REFRESH_TTL_DAYS * 24 * 60 * 60,
  });
}

function clearRefreshCookie(reply: FastifyReply, env: ApiEnv): void {
  reply.clearCookie(refreshCookieName(env), {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    ...(env.COOKIE_DOMAIN !== undefined && env.COOKIE_DOMAIN.length > 0
      ? { domain: env.COOKIE_DOMAIN }
      : {}),
  });
}

export interface AuthRoutesDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
  readonly rateLimiter: RateLimiter;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/v1/auth/login',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['auth'],
        summary: 'Staff email + password login (Argon2id + optional TOTP)',
        body: LoginRequestSchema,
        response: {
          200: AuthTokenResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const { email, password, tenantId, totpCode } = request.body;
      const rateKey = `login:${request.ip}:${email.toLowerCase()}`;
      await deps.rateLimiter.enforce(rateKey, { limit: 5, windowSeconds: 60 });

      const result = await withSystemDb(deps.pool, async (client) => {
        const userRes = await client.query<{
          id: string;
          email: string;
          password_hash: string;
          name: string;
          totp_secret_enc: string | null;
          totp_enabled: boolean;
          status: string;
        }>(
          `SELECT id, email::text, password_hash, name, totp_secret_enc, totp_enabled, status
           FROM users
           WHERE email = $1
           LIMIT 1`,
          [email],
        );
        const user = userRes.rows[0];
        if (user === undefined || user.status !== 'active') {
          throw new AppError({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
            httpStatus: 401,
            message: 'Invalid email or password',
          });
        }

        const passwordValid = await verifySecret(user.password_hash, password);
        if (!passwordValid) {
          throw new AppError({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
            httpStatus: 401,
            message: 'Invalid email or password',
          });
        }

        if (user.totp_enabled && user.totp_secret_enc !== null) {
          if (totpCode === undefined) {
            throw new AppError({
              code: ErrorCode.AUTH_TOTP_REQUIRED,
              httpStatus: 401,
              message: 'TOTP verification code required',
            });
          }
          const secret = decryptField(user.totp_secret_enc, deps.env.DATA_ENCRYPTION_KEY);
          if (!verifyTotpCode(secret, totpCode)) {
            throw new AppError({
              code: ErrorCode.AUTH_TOTP_INVALID,
              httpStatus: 401,
              message: 'Invalid TOTP verification code',
            });
          }
        }

        const memRes = await client.query<{
          tenant_id: string;
          venue_id: string | null;
          role: string;
        }>(
          `SELECT tenant_id, venue_id, role
           FROM memberships
           WHERE user_id = $1
             AND ($2::uuid IS NULL OR tenant_id = $2::uuid)
           ORDER BY created_at ASC
           LIMIT 1`,
          [user.id, tenantId ?? null],
        );

        const membership = memRes.rows[0];
        if (membership === undefined) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'No active workspace membership found for user',
          });
        }

        const role = RoleSchema.parse(membership.role);
        const actor: StaffActor = StaffActorSchema.parse({
          kind: 'staff',
          userId: user.id,
          tenantId: membership.tenant_id,
          venueId: membership.venue_id,
          role,
          email: user.email,
          name: user.name,
          permissions: [...getPermissionsForRole(role)],
        });

        const rawRefresh = generateOpaqueToken(32);
        const refreshHash = sha256Hex(rawRefresh);
        const familyId = uuidv7();
        const refreshId = uuidv7();

        await client.query(
          `INSERT INTO refresh_tokens (id, user_id, tenant_id, family_id, token_hash, expires_at)
           VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '30 days')`,
          [refreshId, user.id, membership.tenant_id, familyId, refreshHash],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip, ua)
           VALUES ($1, $2, $3::uuid, 'staff', 'auth.login', 'user', $4, $5, $6)`,
          [
            uuidv7(),
            membership.tenant_id,
            user.id,
            user.id,
            request.ip,
            request.headers['user-agent'] ?? null,
          ],
        );

        return { actor, rawRefresh };
      });

      const accessToken = await signAccessToken(
        result.actor,
        deps.env.JWT_ACCESS_SECRET,
        ACCESS_TTL_SECONDS,
      );
      setRefreshCookie(reply, deps.env, result.rawRefresh);
      return {
        accessToken,
        expiresInSeconds: ACCESS_TTL_SECONDS,
        actor: result.actor,
      };
    },
  );

  typed.post(
    '/v1/auth/refresh',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['auth'],
        summary: 'Rotate refresh token with reuse detection',
        response: {
          200: AuthTokenResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const cookieVal = request.cookies[refreshCookieName(deps.env)];
      if (cookieVal === undefined || cookieVal.length === 0) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Refresh cookie missing',
        });
      }

      const tokenHash = sha256Hex(cookieVal);
      const result = await withSystemDb(deps.pool, async (client) => {
        const res = await client.query<{
          id: string;
          user_id: string;
          tenant_id: string;
          family_id: string;
          expires_at: Date;
          revoked_at: Date | null;
          replaced_by_id: string | null;
        }>(
          `SELECT id, user_id, tenant_id, family_id, expires_at, revoked_at, replaced_by_id
           FROM refresh_tokens
           WHERE token_hash = $1
           LIMIT 1`,
          [tokenHash],
        );
        const tokenRow = res.rows[0];
        if (tokenRow === undefined) {
          throw new AppError({
            code: ErrorCode.AUTH_UNAUTHORIZED,
            httpStatus: 401,
            message: 'Invalid refresh token',
          });
        }

        // Reuse detection: any already-rotated or revoked token revokes entire family immediately
        if (tokenRow.revoked_at !== null || tokenRow.replaced_by_id !== null) {
          await client.query(
            `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
            [tokenRow.family_id],
          );
          return { status: 'reuse_detected' as const };
        }

        if (tokenRow.expires_at.getTime() <= Date.now()) {
          await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1`, [
            tokenRow.id,
          ]);
          return { status: 'expired' as const };
        }

        const actorRes = await client.query<{
          email: string;
          name: string;
          status: string;
          venue_id: string | null;
          role: string;
        }>(
          `SELECT u.email::text, u.name, u.status, m.venue_id, m.role
           FROM users u
           JOIN memberships m ON m.user_id = u.id AND m.tenant_id = $2
           WHERE u.id = $1
           ORDER BY m.created_at ASC
           LIMIT 1`,
          [tokenRow.user_id, tokenRow.tenant_id],
        );
        const userRow = actorRes.rows[0];
        if (userRow === undefined || userRow.status !== 'active') {
          throw new AppError({
            code: ErrorCode.AUTH_UNAUTHORIZED,
            httpStatus: 401,
            message: 'User no longer active',
          });
        }

        const role = RoleSchema.parse(userRow.role);
        const actor: StaffActor = StaffActorSchema.parse({
          kind: 'staff',
          userId: tokenRow.user_id,
          tenantId: tokenRow.tenant_id,
          venueId: userRow.venue_id,
          role,
          email: userRow.email,
          name: userRow.name,
          permissions: [...getPermissionsForRole(role)],
        });

        const nextRawRefresh = generateOpaqueToken(32);
        const nextRefreshHash = sha256Hex(nextRawRefresh);
        const nextId = uuidv7();

        await client.query(
          `INSERT INTO refresh_tokens (id, user_id, tenant_id, family_id, token_hash, expires_at)
           VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '30 days')`,
          [nextId, tokenRow.user_id, tokenRow.tenant_id, tokenRow.family_id, nextRefreshHash],
        );
        await client.query(
          `UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_id = $2 WHERE id = $1`,
          [tokenRow.id, nextId],
        );

        return { status: 'ok' as const, actor, nextRawRefresh };
      });

      if (result.status === 'reuse_detected') {
        throw new AppError({
          code: ErrorCode.AUTH_TOKEN_REUSE_DETECTED,
          httpStatus: 401,
          message: 'Refresh token reuse detected; session family revoked',
        });
      }
      if (result.status === 'expired') {
        throw new AppError({
          code: ErrorCode.AUTH_TOKEN_EXPIRED,
          httpStatus: 401,
          message: 'Refresh token expired',
        });
      }

      const accessToken = await signAccessToken(
        result.actor,
        deps.env.JWT_ACCESS_SECRET,
        ACCESS_TTL_SECONDS,
      );
      setRefreshCookie(reply, deps.env, result.nextRawRefresh);
      return {
        accessToken,
        expiresInSeconds: ACCESS_TTL_SECONDS,
        actor: result.actor,
      };
    },
  );

  typed.post(
    '/v1/auth/logout',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['auth'],
        summary: 'Revoke refresh token family and clear cookie',
        response: {
          200: z.object({ ok: z.literal(true) }),
        },
      },
    },
    async (request, reply) => {
      const cookieVal = request.cookies[refreshCookieName(deps.env)];
      if (cookieVal !== undefined && cookieVal.length > 0) {
        const tokenHash = sha256Hex(cookieVal);
        await withSystemDb(deps.pool, async (client) => {
          const found = await client.query<{ family_id: string; tenant_id: string; user_id: string }>(
            `SELECT family_id, tenant_id, user_id FROM refresh_tokens WHERE token_hash = $1 LIMIT 1`,
            [tokenHash],
          );
          const row = found.rows[0];
          if (row !== undefined) {
            await client.query(
              `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
              [row.family_id],
            );
            await client.query(
              `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
               VALUES ($1, $2, $3::uuid, 'staff', 'auth.logout', 'user', $4, $5)`,
              [uuidv7(), row.tenant_id, row.user_id, row.user_id, request.ip],
            );
          }
        });
      }
      clearRefreshCookie(reply, deps.env);
      return { ok: true as const };
    },
  );

  typed.post(
    '/v1/auth/pin',
    {
      config: { auth: { kind: 'device' } },
      schema: {
        tags: ['auth'],
        summary: 'Quick-login with 4-6 digit PIN on an enrolled device',
        body: PinLoginRequestSchema,
        response: {
          200: AuthTokenResponseSchema,
        },
      },
    },
    async (request) => {
      const device = request.actor;
      if (device === undefined || device.kind !== 'device') {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Enrolled device required for PIN login',
        });
      }

      const { userId, pin } = request.body;
      await deps.rateLimiter.enforce(`pin:${device.deviceId}:${userId}`, {
        limit: 5,
        windowSeconds: 60,
      });

      const actor = await withTenantDb(deps.pool, device.tenantId, async (client) => {
        const res = await client.query<{
          email: string;
          name: string;
          status: string;
          role: string;
          pin_hash: string | null;
          venue_id: string | null;
        }>(
          `SELECT u.email::text, u.name, u.status, m.role, m.pin_hash, m.venue_id
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.user_id = $1
             AND (m.venue_id IS NULL OR m.venue_id = $2)
           ORDER BY m.venue_id NULLS LAST
           LIMIT 1`,
          [userId, device.venueId],
        );
        const row = res.rows[0];
        if (
          row === undefined ||
          row.status !== 'active' ||
          row.pin_hash === null ||
          !(await verifySecret(row.pin_hash, pin))
        ) {
          throw new AppError({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
            httpStatus: 401,
            message: 'Invalid staff PIN',
          });
        }

        const role = RoleSchema.parse(row.role);
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
           VALUES ($1, $2, $3, 'staff', 'auth.pin_login', 'device', $4::text, $5)`,
          [uuidv7(), device.tenantId, userId, device.deviceId, request.ip],
        );

        return StaffActorSchema.parse({
          kind: 'staff',
          userId,
          tenantId: device.tenantId,
          venueId: row.venue_id ?? device.venueId,
          role,
          email: row.email,
          name: row.name,
          permissions: [...getPermissionsForRole(role)],
        });
      });

      const accessToken = await signAccessToken(
        actor,
        deps.env.JWT_ACCESS_SECRET,
        PIN_ACCESS_TTL_SECONDS,
      );
      return {
        accessToken,
        expiresInSeconds: PIN_ACCESS_TTL_SECONDS,
        actor,
      };
    },
  );

  typed.post(
    '/v1/auth/totp/setup',
    {
      config: { auth: { kind: 'staff' } },
      schema: {
        tags: ['auth'],
        summary: 'Generate and store encrypted TOTP secret (pending verify)',
        response: {
          200: z.object({
            secret: z.string(),
            otpauthUri: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Staff session required',
        });
      }

      const secret = generateTotpSecret();
      const encrypted = encryptField(secret, deps.env.DATA_ENCRYPTION_KEY);

      await withSystemDb(deps.pool, async (client) => {
        await client.query(
          `UPDATE users SET totp_secret_enc = $2, totp_enabled = false, updated_at = NOW() WHERE id = $1`,
          [actor.userId, encrypted],
        );
      });

      const issuer = encodeURIComponent('TableFlow');
      const account = encodeURIComponent(actor.email);
      return {
        secret,
        otpauthUri: `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}`,
      };
    },
  );

  typed.post(
    '/v1/auth/totp/verify',
    {
      config: { auth: { kind: 'staff' } },
      schema: {
        tags: ['auth'],
        summary: 'Verify TOTP code and enable 2FA for staff user',
        body: TotpVerifyRequestSchema,
        response: {
          200: z.object({ enabled: z.literal(true) }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Staff session required',
        });
      }

      await withSystemDb(deps.pool, async (client) => {
        const res = await client.query<{ totp_secret_enc: string | null }>(
          `SELECT totp_secret_enc FROM users WHERE id = $1 LIMIT 1`,
          [actor.userId],
        );
        const enc = res.rows[0]?.totp_secret_enc;
        if (enc === null || enc === undefined) {
          throw new AppError({
            code: ErrorCode.AUTH_TOTP_INVALID,
            httpStatus: 400,
            message: 'TOTP setup has not been initiated',
          });
        }
        const secret = decryptField(enc, deps.env.DATA_ENCRYPTION_KEY);
        if (!verifyTotpCode(secret, request.body.code)) {
          throw new AppError({
            code: ErrorCode.AUTH_TOTP_INVALID,
            httpStatus: 400,
            message: 'Invalid TOTP verification code',
          });
        }
        await client.query(
          `UPDATE users SET totp_enabled = true, updated_at = NOW() WHERE id = $1`,
          [actor.userId],
        );
      });

      return { enabled: true as const };
    },
  );

  typed.get(
    '/v1/auth/me',
    {
      config: { auth: { kind: 'staff_or_device' } },
      schema: {
        tags: ['auth'],
        summary: 'Return current authenticated staff or device actor',
        response: {
          200: z.object({ actor: z.unknown() }),
        },
      },
    },
    async (request) => {
      return { actor: request.actor };
    },
  );
}

export async function checkPasswordNotPwned(
  plain: string,
  enabled: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!enabled) {
    return;
  }
  const sha1 = createHash('sha1').update(plain, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  let text: string | null = null;
  try {
    const res = await fetchFn(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true' },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      text = await res.text();
    }
  } catch {
    return;
  }
  if (text !== null) {
    for (const line of text.split(/\r?\n/)) {
      const [candidateSuffix, countStr] = line.split(':');
      if (candidateSuffix?.trim().toUpperCase() === suffix && Number(countStr ?? '0') > 0) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Password appears in known breach databases; choose a unique passphrase',
        });
      }
    }
  }
}

export async function createStaffPasswordHash(
  plain: string,
  pwnedCheck = false,
): Promise<string> {
  await checkPasswordNotPwned(plain, pwnedCheck);
  return hashSecret(plain);
}
