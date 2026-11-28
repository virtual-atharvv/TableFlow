import { z } from 'zod';
import { UuidSchema } from '../id.js';
import { RoleSchema } from '../rbac.js';

export const LoginRequestSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(256),
  tenantId: UuidSchema.optional(),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});

export const PinLoginRequestSchema = z.object({
  userId: UuidSchema,
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
});

export const TotpVerifyRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
});

export const DeviceKindSchema = z.enum(['staff_tablet', 'kds', 'cashier']);

export const DeviceEnrollRequestSchema = z.object({
  venueId: UuidSchema,
  kind: DeviceKindSchema,
  name: z.string().min(1).max(80),
  stationId: UuidSchema.optional(),
});

export const StaffActorSchema = z.object({
  kind: z.literal('staff'),
  userId: UuidSchema,
  tenantId: UuidSchema,
  venueId: UuidSchema.nullable(),
  role: RoleSchema,
  email: z.string().email(),
  name: z.string(),
  permissions: z.array(z.string()),
});

export const DeviceActorSchema = z.object({
  kind: z.literal('device'),
  deviceId: UuidSchema,
  tenantId: UuidSchema,
  venueId: UuidSchema,
  deviceKind: DeviceKindSchema,
  stationId: UuidSchema.nullable(),
  role: RoleSchema,
  permissions: z.array(z.string()),
});

export const AuthTokenResponseSchema = z.object({
  accessToken: z.string(),
  expiresInSeconds: z.number().int().positive(),
  actor: StaffActorSchema,
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type PinLoginRequest = z.infer<typeof PinLoginRequestSchema>;
export type DeviceEnrollRequest = z.infer<typeof DeviceEnrollRequestSchema>;
export type StaffActor = z.infer<typeof StaffActorSchema>;
export type DeviceActor = z.infer<typeof DeviceActorSchema>;
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;
