import { z } from 'zod';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUIDV7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const UuidSchema = z.string().regex(UUID_REGEX, 'Invalid UUID format');
export const UuidV7Schema = z.string().regex(UUIDV7_REGEX, 'Invalid UUIDv7 format');

let lastTimestampMs = 0;
let sequenceCounter = 0;

/**
 * Generates an RFC-9562 time-sortable UUIDv7 string using CSPRNG bytes.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const ts = Math.max(0, Math.floor(nowMs));
  if (ts > lastTimestampMs) {
    lastTimestampMs = ts;
    sequenceCounter = 0;
  } else {
    sequenceCounter = (sequenceCounter + 1) & 0x0fff;
    if (sequenceCounter === 0) {
      lastTimestampMs += 1;
    }
  }

  const effectiveTs = lastTimestampMs;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Math.floor(effectiveTs / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(effectiveTs / 2 ** 32) & 0xff;
  bytes[2] = (effectiveTs >>> 24) & 0xff;
  bytes[3] = (effectiveTs >>> 16) & 0xff;
  bytes[4] = (effectiveTs >>> 8) & 0xff;
  bytes[5] = effectiveTs & 0xff;

  // Version 7 (0111) + 12-bit monotonic sequence in rand_a for strict ordering within same ms
  bytes[6] = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  bytes[7] = sequenceCounter & 0xff;

  // Variant RFC 4122/9562 (10xx)
  const b8 = bytes[8] ?? 0;
  bytes[8] = (b8 & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function isValidUuidV7(value: string): boolean {
  return UUIDV7_REGEX.test(value);
}
