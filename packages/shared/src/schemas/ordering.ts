import { z } from 'zod';
import { UuidSchema } from '../id.js';
import { OrderItemStatusSchema, OrderStatusSchema } from '../state-machines/index.js';

export const CartItemUpsertSchema = z.object({
  cartItemId: UuidSchema.optional(),
  itemId: UuidSchema,
  variantId: UuidSchema.nullable().optional(),
  modifierIds: z.array(UuidSchema).max(30).default([]),
  qty: z.number().int().min(1).max(99),
  notes: z.string().trim().max(240).nullable().optional(),
  expectedCartVersion: z.number().int().positive().optional(),
});
export type CartItemUpsertInput = z.infer<typeof CartItemUpsertSchema>;

export const CartValidationIssueCodeSchema = z.enum([
  'unavailable',
  'out_of_stock',
  'insufficient_stock',
  'modifier_unavailable',
  'missing_required_modifier',
  'too_many_modifiers',
  'max_per_order_exceeded',
  'age_confirmation_required',
  'table_closed',
  'cooldown_active',
  'max_open_orders_reached',
]);
export type CartValidationIssueCode = z.infer<typeof CartValidationIssueCodeSchema>;

export const CartValidationIssueSchema = z.object({
  code: CartValidationIssueCodeSchema,
  cartItemId: UuidSchema.optional(),
  itemId: UuidSchema.optional(),
  itemName: z.string().optional(),
  availableStock: z.number().int().nonnegative().nullable().optional(),
  message: z.string(),
});
export type CartValidationIssue = z.infer<typeof CartValidationIssueSchema>;

export const CartItemModifierViewSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  priceDeltaMinor: z.number().int(),
  isAvailable: z.boolean(),
});

export const CartItemViewSchema = z.object({
  id: UuidSchema,
  participantId: UuidSchema,
  addedByName: z.string(),
  itemId: UuidSchema,
  name: z.string(),
  variantId: UuidSchema.nullable(),
  variantName: z.string().nullable(),
  qty: z.number().int().positive(),
  unitPriceMinor: z.number().int().nonnegative(),
  lineTotalMinor: z.number().int().nonnegative(),
  taxRateBps: z.number().int().nonnegative(),
  taxInclusive: z.boolean(),
  requiresAgeCheck: z.boolean(),
  isAvailable: z.boolean(),
  modifiers: z.array(CartItemModifierViewSchema),
  notes: z.string().nullable(),
});

export const OrderItemSummarySchema = z.object({
  id: UuidSchema,
  itemId: UuidSchema,
  name: z.string(),
  variantName: z.string().nullable(),
  qty: z.number().int().positive(),
  unitPriceMinor: z.number().int().nonnegative(),
  lineTotalMinor: z.number().int().nonnegative(),
  taxRateBps: z.number().int().nonnegative(),
  taxInclusive: z.boolean(),
  status: OrderItemStatusSchema,
  requiresAgeCheck: z.boolean(),
  allergens: z.array(z.string()),
  notes: z.string().nullable(),
  modifiers: z.array(
    z.object({
      name: z.string(),
      priceDeltaMinor: z.number().int(),
    }),
  ),
});

export const OrderSummarySchema = z.object({
  id: UuidSchema,
  number: z.string(),
  roundNo: z.number().int().positive(),
  status: OrderStatusSchema,
  subtotalMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  totalMinor: z.number().int().nonnegative(),
  currency: z.string(),
  placedAt: z.string().datetime({ offset: true }),
  confirmedAt: z.string().datetime({ offset: true }).nullable(),
  rejectedReason: z.string().nullable(),
  canCancel: z.boolean(),
  items: z.array(OrderItemSummarySchema),
});
export type OrderSummary = z.infer<typeof OrderSummarySchema>;

export const GuestCartStateResponseSchema = z.object({
  cartId: UuidSchema,
  version: z.number().int().positive(),
  currency: z.string(),
  taxMode: z.enum(['inclusive', 'exclusive']),
  items: z.array(CartItemViewSchema),
  pricing: z.object({
    subtotalMinor: z.number().int().nonnegative(),
    taxMinor: z.number().int().nonnegative(),
    totalMinor: z.number().int().nonnegative(),
    requiresAgeCheck: z.boolean(),
  }),
  orders: z.array(OrderSummarySchema),
});
export type GuestCartStateResponse = z.infer<typeof GuestCartStateResponseSchema>;
export type CartItemView = z.infer<typeof CartItemViewSchema>;

export const GuestCartValidateResponseSchema = z.object({
  valid: z.boolean(),
  cartVersion: z.number().int().positive(),
  issues: z.array(CartValidationIssueSchema),
  pricing: z.object({
    subtotalMinor: z.number().int().nonnegative(),
    taxMinor: z.number().int().nonnegative(),
    totalMinor: z.number().int().nonnegative(),
    currency: z.string(),
    requiresAgeCheck: z.boolean(),
  }),
});

export const GuestOrderCreateSchema = z.object({
  expectedCartVersion: z.number().int().positive().optional(),
  ageConfirmed: z.boolean().default(false),
  items: z
    .array(
      z.object({
        itemId: UuidSchema,
        variantId: UuidSchema.nullable().optional(),
        modifierIds: z.array(UuidSchema).max(30).default([]),
        qty: z.number().int().min(1).max(99),
        notes: z.string().trim().max(240).nullable().optional(),
      }),
    )
    .max(60)
    .optional(),
});
export type GuestOrderCreateInput = z.infer<typeof GuestOrderCreateSchema>;
