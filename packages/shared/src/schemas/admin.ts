import { z } from 'zod';
import { UuidSchema } from '../id.js';
import { WifiGateModeSchema } from './engagement.js';

export const DealTypeSchema = z.enum([
  'percent',
  'amount',
  'bundle',
  'bundle_fixed_price',
  'bogo',
  'happy_hour_price',
  'free_item_threshold',
]);
export type DealType = z.infer<typeof DealTypeSchema>;

export const AdminDealViewSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  name: z.string(),
  type: DealTypeSchema,
  rule: z.record(z.string(), z.unknown()),
  schedule: z.record(z.string(), z.unknown()),
  stackable: z.boolean(),
  priority: z.number().int(),
  activeFrom: z.string().nullable(),
  activeTo: z.string().nullable(),
  autoApply: z.boolean(),
});
export type AdminDealView = z.infer<typeof AdminDealViewSchema>;

const AdminDealBaseFields = {
  name: z.string().min(2).max(120),
  type: DealTypeSchema,
  rule: z.record(z.string(), z.unknown()),
  schedule: z.record(z.string(), z.unknown()),
  stackable: z.boolean(),
  priority: z.number().int().min(-100).max(1000),
  activeFrom: z.iso.datetime({ offset: true }).nullable().optional(),
  activeTo: z.iso.datetime({ offset: true }).nullable().optional(),
  autoApply: z.boolean(),
};

export const AdminDealCreateSchema = z.object({
  venueId: UuidSchema.optional(),
  ...AdminDealBaseFields,
  schedule: AdminDealBaseFields.schedule.default({}),
  stackable: AdminDealBaseFields.stackable.default(false),
  priority: AdminDealBaseFields.priority.default(0),
  autoApply: AdminDealBaseFields.autoApply.default(true),
});

export const AdminDealPatchSchema = z.object(AdminDealBaseFields).partial();

export const DealSimulateItemSchema = z.object({
  itemId: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  categoryName: z.string().min(1).max(80),
  unitPriceMinor: z.number().int().min(0),
  qty: z.number().int().min(1).max(50),
});
export type DealSimulateItem = z.infer<typeof DealSimulateItemSchema>;

export const DealSimulateRequestSchema = z.object({
  venueId: UuidSchema.optional(),
  at: z.iso.datetime({ offset: true }).optional(),
  items: z.array(DealSimulateItemSchema).min(1).max(100),
});

export const AppliedDealDetailSchema = z.object({
  dealId: z.string(),
  dealName: z.string(),
  type: DealTypeSchema,
  discountMinor: z.number().int().min(0),
  reason: z.string(),
});
export type AppliedDealDetail = z.infer<typeof AppliedDealDetailSchema>;

export const DealSimulateResponseSchema = z.object({
  originalSubtotalMinor: z.number().int().min(0),
  totalDiscountMinor: z.number().int().min(0),
  finalSubtotalMinor: z.number().int().min(0),
  appliedDeals: z.array(AppliedDealDetailSchema),
});
export type DealSimulateResponse = z.infer<typeof DealSimulateResponseSchema>;

export const AdminSettingsViewSchema = z.object({
  venueId: UuidSchema,
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  defaultLocale: z.string(),
  supportedLocales: z.array(z.string()),
  currency: z.string(),
  brandTheme: z.record(z.string(), z.unknown()),
  receiptFooter: z.string().nullable(),
  googlePlaceId: z.string().nullable(),
  features: z.record(z.string(), z.unknown()),
  orderMode: z.enum(['staff_confirm', 'auto_accept', 'table_prepay']),
  sessionJoinMode: z.enum(['open', 'staff_code', 'host_approval']),
  maxOpenOrdersPerSession: z.number().int().min(1).max(100),
  orderCooldownS: z.number().int().min(0).max(600),
  serviceChargeBps: z.number().int().min(0).max(3000),
  tipPresetsBps: z.array(z.number().int().min(0).max(5000)),
  tipDefaultBps: z.number().int().min(0).max(5000),
  taxMode: z.enum(['exclusive', 'inclusive']),
  rounding: z.enum(['none', 'nearest_unit']),
  wifiGate: WifiGateModeSchema,
  idleSessionMinutes: z.number().int().min(15).max(1440),
  paymentMethodsEnabled: z.array(z.string()),
});
export type AdminSettingsView = z.infer<typeof AdminSettingsViewSchema>;

export const AdminSettingsPatchSchema = z.object({
  venueId: UuidSchema.optional(),
  name: z.string().min(2).max(120).optional(),
  timezone: z.string().min(3).max(80).optional(),
  defaultLocale: z.enum(['en', 'hi']).optional(),
  supportedLocales: z.array(z.enum(['en', 'hi'])).min(1).optional(),
  brandTheme: z.record(z.string(), z.unknown()).optional(),
  receiptFooter: z.string().max(400).nullable().optional(),
  googlePlaceId: z.string().max(120).nullable().optional(),
  features: z.record(z.string(), z.unknown()).optional(),
  orderMode: z.enum(['staff_confirm', 'auto_accept', 'table_prepay']).optional(),
  sessionJoinMode: z.enum(['open', 'staff_code', 'host_approval']).optional(),
  maxOpenOrdersPerSession: z.number().int().min(1).max(100).optional(),
  orderCooldownS: z.number().int().min(0).max(600).optional(),
  serviceChargeBps: z.number().int().min(0).max(3000).optional(),
  tipPresetsBps: z.array(z.number().int().min(0).max(5000)).max(6).optional(),
  tipDefaultBps: z.number().int().min(0).max(5000).optional(),
  taxMode: z.enum(['exclusive', 'inclusive']).optional(),
  rounding: z.enum(['none', 'nearest_unit']).optional(),
  wifiGate: WifiGateModeSchema.optional(),
  idleSessionMinutes: z.number().int().min(15).max(1440).optional(),
  paymentMethodsEnabled: z.array(z.string().min(1).max(30)).min(1).optional(),
});

export const AdminReportQuerySchema = z.object({
  venueId: UuidSchema.optional(),
  days: z.coerce.number().int().min(1).max(365).default(30),
  format: z.enum(['json', 'csv']).default('json'),
});

export const AdminReportResponseSchema = z.object({
  venueId: UuidSchema,
  currency: z.string(),
  windowDays: z.number().int(),
  generatedAt: z.string(),
  summary: z.object({
    grossSalesMinor: z.number().int().min(0),
    capturedRevenueMinor: z.number().int().min(0),
    tipsMinor: z.number().int().min(0),
    discountsMinor: z.number().int().min(0),
    refundsMinor: z.number().int().min(0),
    compsMinor: z.number().int().min(0),
    ordersCount: z.number().int().min(0),
    closedBillsCount: z.number().int().min(0),
    avgCheckMinor: z.number().int().min(0),
    abandonedBillsCount: z.number().int().min(0),
    abandonedSessionsCount: z.number().int().min(0).optional(),
    walkoutLossMinor: z.number().int().min(0).optional(),
    tableTurnsCount: z.number().int().min(0),
  }),
  paymentMix: z.array(
    z.object({
      method: z.string(),
      count: z.number().int().min(0),
      totalMinor: z.number().int().min(0),
    }),
  ),
  dailySales: z.array(
    z.object({
      day: z.string(),
      ordersCount: z.number().int().min(0),
      revenueMinor: z.number().int().min(0),
    }),
  ),
  topItems: z.array(
    z.object({
      itemId: z.string(),
      name: z.string(),
      qtySold: z.number().int().min(0),
      revenueMinor: z.number().int().min(0),
    }),
  ),
  speedOfService: z.object({
    avgAcceptSeconds: z.number().nullable(),
    avgTicketSeconds: z.number().nullable(),
    avgWaiterAckSeconds: z.number().nullable(),
  }),
  reviews: z.object({
    count: z.number().int().min(0),
    avgRating: z.number().nullable(),
    urgentCount: z.number().int().min(0),
  }),
  engagement: z.object({
    loyaltyAccountsCount: z.number().int().min(0),
    redemptionsCount: z.number().int().min(0),
    gameRoomsCount: z.number().int().min(0),
  }),
});
export type AdminReportResponse = z.infer<typeof AdminReportResponseSchema>;
