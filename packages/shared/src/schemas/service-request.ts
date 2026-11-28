import { z } from 'zod';
import { UuidSchema } from '../id.js';
import { ServiceRequestStatusSchema } from '../state-machines/index.js';
import { TableStatusSchema } from './session.js';

export const ServiceRequestTypeSchema = z.enum([
  'call_waiter',
  'water',
  'cutlery',
  'napkins',
  'bill_help',
  'manager',
  'allergen_help',
]);
export type ServiceRequestType = z.infer<typeof ServiceRequestTypeSchema>;

export const GuestServiceRequestCreateSchema = z.object({
  type: ServiceRequestTypeSchema.default('call_waiter'),
  note: z.string().trim().max(200).nullable().optional(),
});

export const ServiceRequestViewSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  sessionId: UuidSchema,
  tableId: UuidSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  sectionId: UuidSchema.nullable(),
  type: ServiceRequestTypeSchema,
  note: z.string().nullable(),
  status: ServiceRequestStatusSchema,
  assigneeId: UuidSchema.nullable(),
  createdAt: z.string().datetime({ offset: true }),
  acknowledgedAt: z.string().datetime({ offset: true }).nullable(),
  resolvedAt: z.string().datetime({ offset: true }).nullable(),
  ageSeconds: z.number().int().nonnegative(),
});
export type ServiceRequestView = z.infer<typeof ServiceRequestViewSchema>;

export const FloorLiveTableSchema = z.object({
  id: UuidSchema,
  floorId: UuidSchema,
  code: z.string(),
  label: z.string(),
  seats: z.number().int().positive(),
  shape: z.enum(['rect', 'round']),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  status: TableStatusSchema,
  sectionId: UuidSchema.nullable(),
  sectionName: z.string().nullable(),
  sectionColor: z.string().nullable(),
  activeSessionId: UuidSchema.nullable(),
  openRequestsCount: z.number().int().nonnegative(),
  hasEscalatedRequest: z.boolean(),
});
export type FloorLiveTable = z.infer<typeof FloorLiveTableSchema>;
