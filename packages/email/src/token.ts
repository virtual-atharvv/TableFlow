import { createDecipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, ErrorCode } from '@tableflow/shared';

export function signReceiptToken(
  receiptId: string,
  secret: string,
  ttlDays = 90,
  nowMs = Date.now(),
): string {
  // Compact encoding (~56 chars total): hex UUID (32 chars) + '.' + base36 expiry ms -> URL-safe < 100 chars
  const compactId = receiptId.replaceAll('-', '').toLowerCase();
  const expMs = nowMs + ttlDays * 86_400_000;
  const payload = `${compactId}.${expMs.toString(36)}`;
  const sig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url').slice(0, 22);
  return `${payload}.${sig}`;
}

export function verifyReceiptToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): string {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2] || parts[0].length !== 32) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Receipt link is invalid or expired',
    });
  }
  const [compactId, expB36, sig] = parts;
  const payload = `${compactId}.${expB36}`;
  const expected = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url').slice(0, 22);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Receipt link is invalid or expired',
    });
  }

  const expMs = Number.parseInt(expB36, 36);
  if (!Number.isFinite(expMs) || expMs < nowMs || !/^[0-9a-f]{32}$/.test(compactId)) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Receipt link has expired',
    });
  }
  return `${compactId.slice(0, 8)}-${compactId.slice(8, 12)}-${compactId.slice(12, 16)}-${compactId.slice(16, 20)}-${compactId.slice(20, 32)}`;
}

export function decryptAesGcmField(payload: string, base64Key: string): string {
  const parts = payload.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Malformed encrypted field',
    });
  }
  const rawBuf = Buffer.from(base64Key, 'base64');
  const key =
    rawBuf.length >= 32 ? rawBuf.subarray(0, 32) : createHash('sha256').update(base64Key, 'utf8').digest();
  const iv = Buffer.from(parts[0], 'base64url');
  const tag = Buffer.from(parts[1], 'base64url');
  if (tag.length !== 16) {
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Invalid encrypted field authentication tag',
    });
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(parts[2], 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
