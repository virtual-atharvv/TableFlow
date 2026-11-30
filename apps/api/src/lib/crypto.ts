import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { SignJWT, jwtVerify } from 'jose';
import { AppError, ErrorCode, StaffActorSchema, type StaffActor } from '@tableflow/shared';

const ARGON2ID_OPTS = {
  algorithm: 2, // Argon2id
  memoryCost: 65536, // 64 MiB (§12.2)
  timeCost: 3, // t >= 3 (§12.2)
  parallelism: 1,
} as const;

export async function hashSecret(plain: string): Promise<string> {
  return argon2Hash(plain, ARGON2ID_OPTS);
}

export async function verifySecret(encodedHash: string, plain: string): Promise<boolean> {
  try {
    return await argon2Verify(encodedHash, plain);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function normalizeAesKey(base64Key: string): Buffer {
  const buf = Buffer.from(base64Key, 'base64');
  if (buf.length >= 32) {
    return buf.subarray(0, 32);
  }
  return createHash('sha256').update(base64Key, 'utf8').digest();
}

export function encryptField(plaintext: string, base64Key: string): string {
  const key = normalizeAesKey(base64Key);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptField(payload: string, base64Key: string): string {
  const parts = payload.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Malformed encrypted field',
    });
  }
  const key = normalizeAesKey(base64Key);
  const iv = Buffer.from(parts[0], 'base64url');
  const tag = Buffer.from(parts[1], 'base64url');
  const ciphertext = Buffer.from(parts[2], 'base64url');
  if (tag.length !== 16) {
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Invalid encrypted field authentication tag',
    });
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function blindIndex(value: string, base64Key: string): string {
  const key = normalizeAesKey(base64Key);
  return createHmac('sha256', key).update(value.trim().toLowerCase(), 'utf8').digest('hex');
}

export async function signAccessToken(
  actor: StaffActor,
  secret: string,
  expiresInSeconds = 900,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ actor })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(actor.userId)
    .setIssuer('tableflow')
    .setAudience('tableflow-api')
    .setIssuedAt()
    .setExpirationTime(`${expiresInSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(token: string, secret: string): Promise<StaffActor> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: 'tableflow',
      audience: 'tableflow-api',
    });
    const parsed = StaffActorSchema.safeParse(payload['actor']);
    if (!parsed.success) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: 'Invalid token claims',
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
      message: 'Invalid or expired access token',
    });
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid base32 character');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function computeTotpCode(secretBase32: string, timestampMs = Date.now(), stepS = 30): string {
  const counter = Math.floor(timestampMs / 1000 / stepS);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(secretBase32);
  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  timestampMs = Date.now(),
  windowSteps = 1,
): boolean {
  if (!/^\d{6}$/.test(code)) {
    return false;
  }
  const codeBuf = Buffer.from(code, 'utf8');
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidate = computeTotpCode(secretBase32, timestampMs + delta * 30_000);
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (timingSafeEqual(codeBuf, candidateBuf)) {
      return true;
    }
  }
  return false;
}
