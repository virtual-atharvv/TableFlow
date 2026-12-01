import { createHmac, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import QRCode from 'qrcode';
import { AppError, ErrorCode, GuestActorSchema, type GuestActor } from '@tableflow/shared';

/**
 * Computes 128-bit truncated HMAC-SHA256 QR signature per §8 F1:
 * sig = base64url(HMAC_SHA256(table_qr_key, venueId|tableId|keyVersion)[0..16])
 */
export function computeQrSignature(
  secretPlain: string,
  venueId: string,
  tableId: string,
  keyVersion: number,
): string {
  const mac = createHmac('sha256', secretPlain)
    .update(`${venueId}|${tableId}|${keyVersion}`, 'utf8')
    .digest();
  return mac.subarray(0, 16).toString('base64url');
}

export function verifyQrSignature(
  secretPlain: string,
  venueId: string,
  tableId: string,
  keyVersion: number,
  providedSig: string,
): boolean {
  const expected = computeQrSignature(secretPlain, venueId, tableId, keyVersion);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedSig, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export interface TableQrUrlOptions {
  readonly mode?: 'subdomain' | 'path';
  readonly baseDomain?: string;
}

export function buildTableQrUrl(
  guestPublicUrl: string,
  venueSlug: string,
  tableCode: string,
  sig: string,
  options?: TableQrUrlOptions,
): string {
  const base = guestPublicUrl.replace(/\/+$/, '');
  const encodedCode = encodeURIComponent(tableCode);
  const encodedSlug = encodeURIComponent(venueSlug);
  const encodedSig = encodeURIComponent(sig);
  const mode = options?.mode ?? 'path';

  if (mode === 'subdomain') {
    const parsed = new URL(base);
    const domainBase =
      options?.baseDomain !== undefined &&
      options.baseDomain.length > 0 &&
      options.baseDomain !== 'localhost'
        ? options.baseDomain
        : parsed.hostname;
    const portSuffix = parsed.port.length > 0 ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${encodedSlug}.${domainBase}${portSuffix}/t/${encodedCode}?k=${encodedSig}`;
  }

  return `${base}/v/${encodedSlug}/t/${encodedCode}?k=${encodedSig}`;
}

export async function renderQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    width: 220,
    errorCorrectionLevel: 'M',
  });
}

export async function signGuestToken(
  actor: GuestActor,
  secret: string,
  expiresInSeconds = 12 * 3600,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ actor })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(actor.participantId)
    .setIssuer('tableflow')
    .setAudience('tableflow-guest')
    .setIssuedAt()
    .setExpirationTime(`${expiresInSeconds}s`)
    .sign(key);
}

export async function verifyGuestToken(token: string, secret: string): Promise<GuestActor> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: 'tableflow',
      audience: 'tableflow-guest',
    });
    const parsed = GuestActorSchema.safeParse(payload['actor']);
    if (!parsed.success) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: 'Invalid guest session claims',
      });
    }
    return parsed.data;
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError({
      code: ErrorCode.AUTH_TOKEN_EXPIRED,
      httpStatus: 401,
      message: 'Invalid or expired guest session token',
    });
  }
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
