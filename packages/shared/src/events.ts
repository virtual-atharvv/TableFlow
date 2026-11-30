import { z } from 'zod';
import { UuidSchema, UuidV7Schema } from './id.js';

export const RoomNameSchema = z
  .string()
  .regex(
    /^(venue:[0-9a-f-]{36}:(floor|orders|expo|menu|station:[0-9a-f-]{36})|(session|table|game):[0-9a-f-]{36})$/i,
    'Invalid realtime room name',
  );

export type ParsedRoom =
  | { kind: 'venue_channel'; venueId: string; channel: 'floor' | 'orders' | 'expo' | 'menu' }
  | { kind: 'station'; venueId: string; stationId: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'table'; tableId: string }
  | { kind: 'game'; gameRoomId: string };

export function parseRoom(room: string): ParsedRoom | null {
  const checked = RoomNameSchema.safeParse(room);
  if (!checked.success) {
    return null;
  }
  const parts = checked.data.split(':');
  if (parts[0] === 'venue' && parts[1] !== undefined) {
    if (parts[2] === 'station' && parts[3] !== undefined) {
      return { kind: 'station', venueId: parts[1], stationId: parts[3] };
    }
    if (
      parts[2] === 'floor' ||
      parts[2] === 'orders' ||
      parts[2] === 'expo' ||
      parts[2] === 'menu'
    ) {
      return { kind: 'venue_channel', venueId: parts[1], channel: parts[2] };
    }
  }
  if (parts[0] === 'session' && parts[1] !== undefined) {
    return { kind: 'session', sessionId: parts[1] };
  }
  if (parts[0] === 'table' && parts[1] !== undefined) {
    return { kind: 'table', tableId: parts[1] };
  }
  if (parts[0] === 'game' && parts[1] !== undefined) {
    return { kind: 'game', gameRoomId: parts[1] };
  }
  return null;
}

export const EventEnvelopeBaseSchema = z.object({
  id: UuidV7Schema,
  seq: z.number().int().nonnegative(),
  room: RoomNameSchema,
  ts: z.string().datetime({ offset: true }),
  venueId: UuidSchema,
  v: z.literal(1),
});

export const EVENT_TYPES = [
  'session.opened',
  'participant.joined',
  'participant.left',
  'session.closed',
  'cart.updated',
  'order.submitted',
  'order.confirmed',
  'order.rejected',
  'order.cancelled',
  'order.status_changed',
  'order.item.fired',
  'order.item.preparing',
  'order.item.ready',
  'order.item.served',
  'order.item.voided',
  'kds.ticket.created',
  'kds.ticket.updated',
  'kds.ticket.bumped',
  'kds.ticket.recalled',
  'service_request.created',
  'service_request.acknowledged',
  'service_request.resolved',
  'service_request.escalated',
  'table.status_changed',
  'menu.availability_changed',
  'menu.published',
  'bill.updated',
  'bill.claim.changed',
  'payment.pending',
  'payment.captured',
  'payment.failed',
  'payment.refunded',
  'receipt.sent',
  'game.lobby',
  'game.state',
  'game.finished',
  'reward.points_changed',
] as const;

export const EventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventTypeSchema>;

export const EVENT_PAYLOAD_SCHEMAS = {
  'session.opened': z.object({ sessionId: UuidSchema, tableId: UuidSchema, code: z.string() }),
  'participant.joined': z.object({
    sessionId: UuidSchema,
    participantId: UuidSchema,
    displayName: z.string(),
  }),
  'participant.left': z.object({ sessionId: UuidSchema, participantId: UuidSchema }),
  'session.closed': z.object({ sessionId: UuidSchema, tableId: UuidSchema, reason: z.string() }),
  'cart.updated': z.object({ sessionId: UuidSchema, cartVersion: z.number().int().nonnegative() }),
  'order.submitted': z.object({
    orderId: UuidSchema,
    sessionId: UuidSchema,
    number: z.string(),
    roundNo: z.number().int().positive(),
  }),
  'order.confirmed': z.object({ orderId: UuidSchema, confirmedByUserId: UuidSchema.nullable() }),
  'order.rejected': z.object({ orderId: UuidSchema, reason: z.string() }),
  'order.cancelled': z.object({ orderId: UuidSchema }),
  'order.status_changed': z.object({ orderId: UuidSchema, from: z.string(), to: z.string() }),
  'order.item.fired': z.object({ orderId: UuidSchema, orderItemId: UuidSchema, stationId: UuidSchema }),
  'order.item.preparing': z.object({ orderId: UuidSchema, orderItemId: UuidSchema }),
  'order.item.ready': z.object({ orderId: UuidSchema, orderItemId: UuidSchema }),
  'order.item.served': z.object({ orderId: UuidSchema, orderItemId: UuidSchema }),
  'order.item.voided': z.object({ orderId: UuidSchema, orderItemId: UuidSchema, reason: z.string() }),
  'kds.ticket.created': z.object({ orderId: UuidSchema, stationId: UuidSchema }),
  'kds.ticket.updated': z.object({ orderId: UuidSchema, stationId: UuidSchema }),
  'kds.ticket.bumped': z.object({ orderId: UuidSchema, orderItemId: UuidSchema, stationId: UuidSchema }),
  'kds.ticket.recalled': z.object({ orderId: UuidSchema, orderItemId: UuidSchema, stationId: UuidSchema }),
  'service_request.created': z.object({
    requestId: UuidSchema,
    tableId: UuidSchema,
    type: z.string(),
  }),
  'service_request.acknowledged': z.object({
    requestId: UuidSchema,
    acknowledgedByUserId: UuidSchema,
  }),
  'service_request.resolved': z.object({ requestId: UuidSchema }),
  'service_request.escalated': z.object({ requestId: UuidSchema, tableId: UuidSchema }),
  'table.status_changed': z.object({ tableId: UuidSchema, from: z.string(), to: z.string() }),
  'menu.availability_changed': z.object({ itemId: UuidSchema, isAvailable: z.boolean() }),
  'menu.published': z.object({ menuId: UuidSchema, publishedAt: z.string() }),
  'bill.updated': z.object({
    billId: UuidSchema,
    version: z.number().int().positive(),
    balanceMinor: z.number().int(),
  }),
  'bill.claim.changed': z.object({ billId: UuidSchema, billLineId: UuidSchema }),
  'payment.pending': z.object({
    paymentId: UuidSchema,
    billId: UuidSchema,
    amountMinor: z.number().int().nonnegative(),
  }),
  'payment.captured': z.object({
    paymentId: UuidSchema,
    billId: UuidSchema,
    amountMinor: z.number().int().nonnegative(),
  }),
  'payment.failed': z.object({ paymentId: UuidSchema, failureCode: z.string() }),
  'payment.refunded': z.object({
    paymentId: UuidSchema,
    refundId: UuidSchema,
    amountMinor: z.number().int().positive(),
  }),
  'receipt.sent': z.object({ receiptId: UuidSchema, paymentId: UuidSchema.nullable() }),
  'game.lobby': z.object({ roomId: UuidSchema, gameType: z.string() }),
  'game.state': z.object({
    roomId: UuidSchema,
    turn: z.number().int().nonnegative(),
    event: z.enum(['move', 'started', 'player_disconnected', 'player_reconnected']).optional(),
    participantId: UuidSchema.optional(),
    disconnectDeadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
  }),
  'game.finished': z.object({
    roomId: UuidSchema,
    winnerParticipantId: UuidSchema.nullable(),
    reason: z.enum(['normal', 'forfeit', 'abandoned']).optional(),
    pointsAwarded: z.number().int().nonnegative().optional(),
  }),
  'reward.points_changed': z.object({
    accountId: UuidSchema,
    delta: z.number().int(),
    balance: z.number().int().nonnegative(),
  }),
} as const;

export const EventEnvelopeSchema = EventEnvelopeBaseSchema.extend({
  type: EventTypeSchema,
  payload: z.record(z.unknown()),
}).superRefine((val, ctx) => {
  const payloadSchema = EVENT_PAYLOAD_SCHEMAS[val.type];
  const parsed = payloadSchema.safeParse(val.payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload', ...issue.path],
        message: issue.message,
      });
    }
  }
});

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
