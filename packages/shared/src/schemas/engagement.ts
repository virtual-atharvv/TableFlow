import { z } from 'zod';
import { SupportedLocaleSchema } from '../i18n.js';
import { UuidSchema } from '../id.js';
import { PaymentMethodSchema } from './billing.js';

export function buildGoogleReviewUrl(googlePlaceId: string | null | undefined): string | null {
  if (googlePlaceId === null || googlePlaceId === undefined || googlePlaceId.trim().length === 0) {
    return null;
  }
  return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(googlePlaceId.trim())}`;
}

export const GuestReceiptEmailSetSchema = z.object({
  email: z.string().trim().email().max(240),
  marketingConsent: z.boolean().default(false),
  locale: SupportedLocaleSchema.optional(),
});

export const FeedbackCategorySchema = z.enum([
  'food',
  'service',
  'ambience',
  'billing',
  'cleanliness',
  'other',
]);
export type FeedbackCategory = z.infer<typeof FeedbackCategorySchema>;

export const GuestReviewCreateSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(800).nullable().optional(),
});

export const GuestFeedbackCreateSchema = z.object({
  category: FeedbackCategorySchema.default('other'),
  message: z.string().trim().min(1).max(1000),
  contactOk: z.boolean().default(false),
});

export const PublicReceiptViewSchema = z.object({
  receiptId: UuidSchema,
  receiptNumber: z.string(),
  venueName: z.string(),
  venueAddress: z.string().nullable(),
  taxIds: z.record(z.string(), z.string()),
  receiptFooter: z.string().nullable(),
  currency: z.string(),
  timezone: z.string(),
  locale: SupportedLocaleSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  issuedAt: z.string().datetime({ offset: true }),
  status: z.string(),
  subtotalMinor: z.number().int().nonnegative(),
  discountMinor: z.number().int().nonnegative(),
  serviceChargeMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  tipMinor: z.number().int().nonnegative(),
  roundingMinor: z.number().int(),
  totalMinor: z.number().int().nonnegative(),
  paidMinor: z.number().int().nonnegative(),
  lines: z.array(
    z.object({
      description: z.string(),
      qty: z.number().int().positive(),
      amountMinor: z.number().int().nonnegative(),
      taxMinor: z.number().int().nonnegative(),
    }),
  ),
  payments: z.array(
    z.object({
      method: PaymentMethodSchema,
      amountMinor: z.number().int().nonnegative(),
      tipMinor: z.number().int().nonnegative(),
      capturedAt: z.string().datetime({ offset: true }).nullable(),
    }),
  ),
  googleReviewUrl: z.string().nullable(),
});
export type PublicReceiptView = z.infer<typeof PublicReceiptViewSchema>;

export const GuestReceiptStatusSchema = z.object({
  receiptId: UuidSchema,
  receiptNumber: z.string(),
  receiptToken: z.string(),
  receiptPath: z.string(),
  status: z.string(),
  hasEmail: z.boolean(),
  googleReviewUrl: z.string().nullable(),
});
export type GuestReceiptStatus = z.infer<typeof GuestReceiptStatusSchema>;

export const GuestReviewResultSchema = z.object({
  id: UuidSchema,
  sessionId: UuidSchema,
  rating: z.number().int().min(1).max(5),
  comment: z.string().nullable(),
  pointsAwarded: z.number().int().nonnegative(),
  lowRatingUrgentAlert: z.boolean(),
  googleReviewUrl: z.string().nullable(),
});
export type GuestReviewResult = z.infer<typeof GuestReviewResultSchema>;

export const StaffReviewAlertViewSchema = z.object({
  id: UuidSchema,
  sessionId: UuidSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().nullable(),
  sharedToGoogleClicked: z.boolean(),
  urgent: z.boolean(),
  createdAt: z.string().datetime({ offset: true }),
  privateFeedback: z.array(
    z.object({
      id: UuidSchema,
      category: z.string(),
      message: z.string(),
      contactOk: z.boolean(),
      createdAt: z.string().datetime({ offset: true }),
    }),
  ),
});
export type StaffReviewAlertView = z.infer<typeof StaffReviewAlertViewSchema>;
