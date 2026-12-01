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
  placedAt: z.iso.datetime({ offset: true }),
  confirmedAt: z.iso.datetime({ offset: true }).nullable(),
  rejectedReason: z.string().nullable(),
  canCancel: z.boolean(),
  etaMinutes: z.number().int().nonnegative().nullable().optional(),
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

export const StaffOrdersQuerySchema = z.object({
  venueId: UuidSchema.optional(),
  status: OrderStatusSchema.optional(),
  tableId: UuidSchema.optional(),
});

export const StaffOrderConfirmSchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  holdCourses: z.array(z.number().int().min(1).max(5)).max(5).optional(),
  stationOverrides: z
    .array(
      z.object({
        orderItemId: UuidSchema,
        stationId: UuidSchema,
      }),
    )
    .optional(),
});

export const OrderFireCourseSchema = z.object({
  course: z.number().int().min(1).max(5).optional(),
});

export const SessionAbandonSchema = z.object({
  reason: z.string().trim().min(1).max(240),
});

export const StaffOrderRejectSchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(240),
  suggestedItemIds: z.array(UuidSchema).max(5).optional(),
});

export const StaffAssistedOrderCreateSchema = z.object({
  tableId: UuidSchema,
  items: z
    .array(
      z.object({
        itemId: UuidSchema,
        variantId: UuidSchema.nullable().optional(),
        modifierIds: z.array(UuidSchema).max(30).default([]),
        qty: z.number().int().min(1).max(99),
        notes: z.string().trim().max(240).nullable().optional(),
        course: z.number().int().min(1).max(5).default(1),
      }),
    )
    .min(1)
    .max(60),
  autoFire: z.boolean().default(true),
});

export const OrderItemVoidSchema = z.object({
  reason: z.string().trim().min(1).max(240),
  comp: z.boolean().default(false),
});

export const TableTransferSchema = z.object({
  toTableId: UuidSchema,
});

export const TableMergeSchema = z.object({
  targetSessionId: UuidSchema,
});

export const TableSplitSchema = z.object({
  toTableId: UuidSchema,
  orderItemIds: z.array(UuidSchema).min(1).max(60),
});

export const SessionTableNoteSchema = z.object({
  tableNote: z.string().trim().max(240).nullable(),
});

export const TableStatusUpdateSchema = z.object({
  status: z.enum(['free', 'occupied', 'needs_help', 'paying', 'dirty', 'blocked']),
});

export const StaffOrderItemViewSchema = OrderItemSummarySchema.extend({
  stationId: UuidSchema.nullable(),
  stationName: z.string().nullable(),
  course: z.number().int().positive(),
  firedAt: z.iso.datetime({ offset: true }).nullable(),
  voidReason: z.string().nullable(),
});

export const StaffOrderViewSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  sessionId: UuidSchema,
  tableId: UuidSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  number: z.string(),
  roundNo: z.number().int().positive(),
  status: OrderStatusSchema,
  version: z.number().int().positive(),
  subtotalMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  totalMinor: z.number().int().nonnegative(),
  currency: z.string(),
  placedAt: z.iso.datetime({ offset: true }),
  confirmedAt: z.iso.datetime({ offset: true }).nullable(),
  rejectedReason: z.string().nullable(),
  items: z.array(StaffOrderItemViewSchema),
});
export type StaffOrderView = z.infer<typeof StaffOrderViewSchema>;

export const AdminStationCreateSchema = z.object({
  venueId: UuidSchema,
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#dc2626'),
  sort: z.number().int().default(0),
  printTarget: z.string().max(120).nullable().optional(),
});

export const AdminRoutingRuleCreateSchema = z.object({
  venueId: UuidSchema,
  stationId: UuidSchema,
  priority: z.number().int().min(0).max(1000).default(10),
  match: z.object({
    itemId: UuidSchema.optional(),
    categoryId: UuidSchema.optional(),
    course: z.number().int().min(1).max(5).optional(),
    tag: z.string().trim().min(1).max(40).optional(),
  }),
});

export const KdsTicketsQuerySchema = z.object({
  venueId: UuidSchema.optional(),
  stationId: UuidSchema.optional(),
  includeReady: z.coerce.boolean().optional(),
  expo: z.coerce.boolean().optional(),
});

export const KdsTicketItemSchema = z.object({
  id: UuidSchema,
  orderId: UuidSchema,
  itemId: UuidSchema,
  name: z.string(),
  variantName: z.string().nullable(),
  qty: z.number().int().positive(),
  status: OrderItemStatusSchema,
  stationId: UuidSchema.nullable(),
  stationName: z.string().nullable(),
  course: z.number().int().positive(),
  prepTargetS: z.number().int().positive(),
  firedAt: z.iso.datetime({ offset: true }).nullable(),
  readyAt: z.iso.datetime({ offset: true }).nullable(),
  notes: z.string().nullable(),
  allergens: z.array(z.string()),
  modifiers: z.array(z.string()),
});

export const KdsTicketViewSchema = z.object({
  orderId: UuidSchema,
  orderNumber: z.string(),
  roundNo: z.number().int().positive(),
  tableCode: z.string(),
  tableLabel: z.string(),
  tableNote: z.string().nullable().optional(),
  orderStatus: OrderStatusSchema,
  earliestFiredAt: z.iso.datetime({ offset: true }).nullable(),
  allergens: z.array(z.string()),
  items: z.array(KdsTicketItemSchema),
});
export type KdsTicketView = z.infer<typeof KdsTicketViewSchema>;
