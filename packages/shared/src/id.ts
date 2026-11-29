import { z } from 'zod';
export { uuidv7 } from './client.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUIDV7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const UuidSchema = z.string().regex(UUID_REGEX, 'Invalid UUID format');
export const UuidV7Schema = z.string().regex(UUIDV7_REGEX, 'Invalid UUIDv7 format');

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function isValidUuidV7(value: string): boolean {
  return UUIDV7_REGEX.test(value);
}
