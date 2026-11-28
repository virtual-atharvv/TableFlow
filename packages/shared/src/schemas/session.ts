import { z } from 'zod';
import { UuidSchema } from '../id.js';

export const TableStatusSchema = z.enum([
  'free',
  'occupied',
  'needs_help',
  'paying',
  'dirty',
  'blocked',
]);
export type TableStatus = z.infer<typeof TableStatusSchema>;

export const SessionJoinModeSchema = z.enum(['open', 'host_approval', 'staff_code']);
export type SessionJoinMode = z.infer<typeof SessionJoinModeSchema>;

export const GuestActorSchema = z.object({
  kind: z.literal('guest'),
  tenantId: UuidSchema,
  venueId: UuidSchema,
  tableId: UuidSchema,
  sessionId: UuidSchema,
  participantId: UuidSchema,
  isHost: z.boolean(),
  displayName: z.string(),
});
export type GuestActor = z.infer<typeof GuestActorSchema>;

export const SessionResolveRequestSchema = z.object({
  venueSlug: z.string().min(1).max(80),
  tableCode: z.string().min(1).max(20),
  k: z.string().min(8).max(64),
  displayName: z.string().trim().min(1).max(40).optional(),
  joinCode: z.string().trim().length(4).optional(),
  geo: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
});

export const SessionResolveResponseSchema = z.object({
  status: z.enum(['joined', 'requires_staff_code', 'requires_host_approval']),
  sessionId: UuidSchema,
  tableId: UuidSchema,
  tableCode: z.string(),
  sessionCode: z.string(),
  joinMode: SessionJoinModeSchema,
  participantId: UuidSchema.optional(),
  joinRequestId: UuidSchema.optional(),
  guestToken: z.string().optional(),
  geofenceWarning: z.boolean().optional(),
});

export const ParticipantUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  locale: z.string().min(2).max(10).optional(),
  excludedAllergens: z.array(z.string().min(1).max(40)).max(20).optional(),
});

export const JoinRequestCreateSchema = z.object({
  displayName: z.string().trim().min(1).max(40),
});

export const JoinRequestDecisionSchema = z.object({
  approve: z.boolean(),
});

export const JoinCodeVerifySchema = z.object({
  code: z.string().trim().length(4),
  displayName: z.string().trim().min(1).max(40).optional(),
});

export const AdminFloorCreateSchema = z.object({
  venueId: UuidSchema,
  name: z.string().trim().min(1).max(80),
  sort: z.number().int().default(0),
});

export const AdminSectionCreateSchema = z.object({
  venueId: UuidSchema,
  name: z.string().trim().min(1).max(80),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0f766e'),
});

export const AdminTableCreateSchema = z.object({
  venueId: UuidSchema,
  floorId: UuidSchema,
  code: z.string().trim().min(1).max(16),
  label: z.string().trim().min(1).max(40),
  seats: z.number().int().min(1).max(32).default(4),
  shape: z.enum(['rect', 'round']).default('rect'),
  x: z.number().default(100),
  y: z.number().default(100),
  w: z.number().positive().default(96),
  h: z.number().positive().default(84),
  rotation: z.number().default(0),
  sectionId: UuidSchema.optional(),
});

export const AdminTablePatchSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  seats: z.number().int().min(1).max(32).optional(),
  shape: z.enum(['rect', 'round']).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
  rotation: z.number().optional(),
  sectionId: UuidSchema.nullable().optional(),
  status: TableStatusSchema.optional(),
});

export type SessionResolveRequest = z.infer<typeof SessionResolveRequestSchema>;
export type SessionResolveResponse = z.infer<typeof SessionResolveResponseSchema>;
export type AdminTablePatch = z.infer<typeof AdminTablePatchSchema>;
