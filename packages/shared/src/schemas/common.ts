import { z } from 'zod';
import { RoomNameSchema } from '../events.js';
import { UuidSchema } from '../id.js';

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  ts: z.string().datetime(),
});

export const ReadyResponseSchema = z.object({
  status: z.enum(['ready', 'degraded', 'unavailable']),
  ts: z.string().datetime(),
  checks: z.object({
    postgres: z.enum(['up', 'down']),
    redis: z.enum(['up', 'degraded', 'down']),
  }),
});

export const CursorPaginationQuerySchema = z.object({
  cursor: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const SyncQuerySchema = z.object({
  room: RoomNameSchema,
  sinceSeq: z.coerce.number().int().min(0).default(0),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;
export type CursorPaginationQuery = z.infer<typeof CursorPaginationQuerySchema>;
export type SyncQuery = z.infer<typeof SyncQuerySchema>;
