import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import {
  AppError,
  assertPermission,
  DeviceActorSchema,
  ErrorCode,
  getPermissionsForRole,
  RoleSchema,
  type DeviceActor,
  type GuestActor,
  type Permission,
  type StaffActor,
} from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import { sha256Hex, verifyAccessToken } from '../lib/crypto.js';
import { verifyGuestToken } from '../lib/qr.js';

export type AuthPolicy =
  | { readonly kind: 'public' }
  | { readonly kind: 'internal' }
  | { readonly kind: 'guest' }
  | { readonly kind: 'staff'; readonly permissions?: readonly Permission[] | undefined }
  | { readonly kind: 'device'; readonly permissions?: readonly Permission[] | undefined }
  | { readonly kind: 'staff_or_device'; readonly permissions?: readonly Permission[] | undefined }
  | {
      readonly kind: 'staff_or_device_or_guest';
      readonly permissions?: readonly Permission[] | undefined;
    };

export type AuthenticatedActor = StaffActor | DeviceActor;

export interface RouteAuthRecord {
  readonly method: string;
  readonly url: string;
  readonly auth: AuthPolicy;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: AuthPolicy;
  }
  interface FastifyRequest {
    correlationId: string;
    actor?: AuthenticatedActor | undefined;
    guest?: GuestActor | undefined;
  }
}

export interface AuthPluginDeps {
  readonly pool: pg.Pool;
  readonly jwtAccessSecret: string;
  readonly guestSessionSecret: string;
  readonly isProd: boolean;
  readonly cookieDomain?: string | undefined;
  readonly registry?: RouteAuthRecord[];
}

export function guestCookieName(isProd: boolean, hasCookieDomain = false): string {
  return isProd && !hasCookieDomain ? '__Host-tf_guest' : 'tf_guest';
}

/** Narrow request.guest or fail closed if called outside guest auth preHandler. */
export function requireGuest(request: FastifyRequest, message = 'Guest session required'): GuestActor {
  if (request.guest === undefined) {
    throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message });
  }
  return request.guest;
}

/** Narrow request.actor (staff or device) or fail closed. */
export function requireActor(request: FastifyRequest): AuthenticatedActor {
  if (request.actor === undefined) {
    throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Unauthorized' });
  }
  return request.actor;
}

/** Narrow request.actor to signed-in StaffActor or fail closed with 403/401. */
export function requireStaff(
  request: FastifyRequest,
  opts?: { readonly httpStatus?: 401 | 403; readonly message?: string },
): StaffActor {
  if (request.actor === undefined || request.actor.kind !== 'staff') {
    const httpStatus = opts?.httpStatus ?? 403;
    throw new AppError({
      code: httpStatus === 401 ? ErrorCode.AUTH_UNAUTHORIZED : ErrorCode.AUTH_FORBIDDEN,
      httpStatus,
      message: opts?.message ?? 'Signed-in staff user required',
    });
  }
  return request.actor;
}

async function resolveDeviceActor(
  pool: pg.Pool,
  rawDeviceToken: string,
): Promise<DeviceActor> {
  const tokenHash = sha256Hex(rawDeviceToken);
  const row = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      kind: 'staff_tablet' | 'kds' | 'cashier';
      station_id: string | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, tenant_id, venue_id, kind, station_id, revoked_at
       FROM devices
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    const device = res.rows[0];
    if (device !== undefined && device.revoked_at === null) {
      await client.query(`UPDATE devices SET last_seen_at = NOW() WHERE id = $1`, [device.id]);
    }
    return device;
  });

  if (row === undefined) {
    throw new AppError({
      code: ErrorCode.AUTH_UNAUTHORIZED,
      httpStatus: 401,
      message: 'Invalid device token',
    });
  }
  if (row.revoked_at !== null) {
    throw new AppError({
      code: ErrorCode.AUTH_DEVICE_REVOKED,
      httpStatus: 401,
      message: 'Device has been revoked',
    });
  }

  const mappedRole = row.kind === 'kds' ? 'kitchen' : row.kind === 'cashier' ? 'cashier' : 'waiter';
  const role = RoleSchema.parse(mappedRole);
  return DeviceActorSchema.parse({
    kind: 'device',
    deviceId: row.id,
    tenantId: row.tenant_id,
    venueId: row.venue_id,
    deviceKind: row.kind,
    stationId: row.station_id,
    role,
    permissions: [...getPermissionsForRole(role)],
  });
}

function extractBearer(authHeader: string | undefined): string | null {
  if (authHeader === undefined) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export function registerAuthHooks(app: FastifyInstance, deps: AuthPluginDeps): void {
  app.addHook('onRoute', (routeOptions) => {
    const isDocsRoute = routeOptions.url === '/docs' || routeOptions.url.startsWith('/docs/');
    if (isDocsRoute) {
      return;
    }
    const policy = routeOptions.config?.auth;
    if (policy === undefined) {
      throw new Error(
        `Route ${String(routeOptions.method)} ${routeOptions.url} is missing explicit config.auth policy`,
      );
    }
    deps.registry?.push({
      method: Array.isArray(routeOptions.method)
        ? routeOptions.method.join(',')
        : routeOptions.method,
      url: routeOptions.url,
      auth: policy,
    });
  });

  app.addHook('preHandler', async (request: FastifyRequest, _reply: FastifyReply) => {
    const isDocsRoute =
      request.url === '/docs' || request.url.startsWith('/docs/') || request.url.startsWith('/docs?');
    if (isDocsRoute) {
      return;
    }

    const policy = request.routeOptions.config.auth;
    if (policy === undefined) {
      throw new AppError({
        code: ErrorCode.AUTH_FORBIDDEN,
        httpStatus: 403,
        message: 'Route access policy missing; denied by default',
      });
    }

    if (policy.kind === 'public' || policy.kind === 'internal') {
      return;
    }

    const bearer = extractBearer(request.headers.authorization);

    if (policy.kind === 'guest') {
      const hasCookieDomain = deps.cookieDomain !== undefined && deps.cookieDomain.length > 0;
      const cookieToken =
        request.cookies[guestCookieName(deps.isProd, hasCookieDomain)] ??
        request.cookies['tf_guest'];
      const rawGuestToken =
        bearer !== null && bearer.length > 0 ? bearer : cookieToken;
      if (rawGuestToken === undefined || rawGuestToken.length === 0) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Guest table session required',
        });
      }
      request.guest = await verifyGuestToken(rawGuestToken, deps.guestSessionSecret);
      return;
    }

    const deviceHeader =
      typeof request.headers['x-device-token'] === 'string'
        ? request.headers['x-device-token']
        : undefined;

    let actor: AuthenticatedActor | undefined;
    if (policy.kind === 'staff') {
      if (bearer === null) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Bearer access token required',
        });
      }
      actor = await verifyAccessToken(bearer, deps.jwtAccessSecret);
    } else if (policy.kind === 'device') {
      if (deviceHeader === undefined) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Device token required',
        });
      }
      actor = await resolveDeviceActor(deps.pool, deviceHeader);
    } else if (policy.kind === 'staff_or_device_or_guest') {
      const cookieToken = request.cookies[guestCookieName(deps.isProd)];
      if (deviceHeader !== undefined) {
        actor = await resolveDeviceActor(deps.pool, deviceHeader);
      } else if (bearer !== null && bearer.length > 0) {
        try {
          actor = await verifyAccessToken(bearer, deps.jwtAccessSecret);
        } catch {
          request.guest = await verifyGuestToken(bearer, deps.guestSessionSecret);
          return;
        }
      } else if (cookieToken !== undefined && cookieToken.length > 0) {
        request.guest = await verifyGuestToken(cookieToken, deps.guestSessionSecret);
        return;
      } else {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Authentication required',
        });
      }
    } else {
      if (bearer !== null) {
        actor = await verifyAccessToken(bearer, deps.jwtAccessSecret);
      } else if (deviceHeader !== undefined) {
        actor = await resolveDeviceActor(deps.pool, deviceHeader);
      } else {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Authentication required',
        });
      }
    }

    request.actor = actor;

    if (policy.permissions !== undefined) {
      for (const perm of policy.permissions) {
        assertPermission(actor.role, perm);
      }
    }
  });
}
