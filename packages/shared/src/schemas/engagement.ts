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
  email: z.string().trim().pipe(z.email().max(240)),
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
  issuedAt: z.iso.datetime({ offset: true }),
  status: z.string(),
  subtotalMinor: z.number().int().nonnegative(),
  discountMinor: z.number().int().nonnegative(),
  serviceChargeMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  taxBreakdown: z
    .array(
      z.object({
        rateBps: z.number().int().nonnegative(),
        taxableMinor: z.number().int().nonnegative(),
        taxMinor: z.number().int().nonnegative(),
      }),
    )
    .optional(),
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
      capturedAt: z.iso.datetime({ offset: true }).nullable(),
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
  createdAt: z.iso.datetime({ offset: true }),
  privateFeedback: z.array(
    z.object({
      id: UuidSchema,
      category: z.string(),
      message: z.string(),
      contactOk: z.boolean(),
      createdAt: z.iso.datetime({ offset: true }),
    }),
  ),
});
export type StaffReviewAlertView = z.infer<typeof StaffReviewAlertViewSchema>;

// ---------------------------------------------------------------------------
// Phase P9: Wi-Fi, Loyalty / Rewards, & Deterministic Games
// ---------------------------------------------------------------------------

export const WifiGateModeSchema = z.enum(['always', 'after_first_order', 'after_payment']);
export type WifiGateMode = z.infer<typeof WifiGateModeSchema>;

export const GuestWifiViewSchema = z.object({
  configured: z.boolean(),
  unlocked: z.boolean(),
  gateMode: WifiGateModeSchema,
  unlockReason: z.string().nullable(),
  ssid: z.string().nullable(),
  password: z.string().nullable(),
  security: z.string().nullable(),
  hidden: z.boolean(),
  qrPayload: z.string().nullable(),
});
export type GuestWifiView = z.infer<typeof GuestWifiViewSchema>;

export const AdminWifiUpdateSchema = z.object({
  venueId: UuidSchema.optional(),
  ssid: z.string().trim().min(1).max(64),
  password: z.string().trim().min(1).max(128),
  security: z.enum(['WPA2', 'WPA3', 'OPEN']).default('WPA2'),
  hidden: z.boolean().default(false),
  rotateEveryDays: z.number().int().min(1).max(365).default(90),
  gateMode: WifiGateModeSchema.optional(),
});

export const RewardItemViewSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  pointsCost: z.number().int().positive(),
  type: z.enum(['free_item', 'percent_off', 'amount_off']),
  value: z.number().int().nonnegative(),
  stock: z.number().int().nonnegative().nullable(),
  active: z.boolean(),
});
export type RewardItemView = z.infer<typeof RewardItemViewSchema>;

export const LoyaltyLedgerEntrySchema = z.object({
  id: UuidSchema,
  delta: z.number().int(),
  reason: z.string(),
  refId: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});

export const GuestLoyaltySummarySchema = z.object({
  linked: z.boolean(),
  pointsBalance: z.number().int().nonnegative(),
  lifetimePoints: z.number().int().nonnegative(),
  tier: z.string(),
  rewards: z.array(RewardItemViewSchema),
  redemptions: z.array(
    z.object({
      id: UuidSchema,
      rewardId: UuidSchema,
      rewardName: z.string(),
      code: z.string(),
      status: z.string(),
      createdAt: z.iso.datetime({ offset: true }),
    }),
  ),
  ledger: z.array(LoyaltyLedgerEntrySchema),
});
export type GuestLoyaltySummary = z.infer<typeof GuestLoyaltySummarySchema>;

export const GuestLoyaltyOptInSchema = z.object({
  email: z.string().trim().pipe(z.email()).optional(),
  phone: z.string().trim().min(6).max(20).optional(),
  marketingConsent: z.boolean().default(false),
});

export const GuestRedeemResultSchema = z.object({
  redemptionId: UuidSchema,
  code: z.string(),
  rewardName: z.string(),
  pointsSpent: z.number().int().positive(),
  pointsBalance: z.number().int().nonnegative(),
  appliedBillId: UuidSchema.nullable(),
  discountAppliedMinor: z.number().int().nonnegative(),
});
export type GuestRedeemResult = z.infer<typeof GuestRedeemResultSchema>;

export const AdminRewardCreateSchema = z.object({
  venueId: UuidSchema.optional(),
  name: z.string().trim().min(1).max(120),
  pointsCost: z.number().int().positive(),
  type: z.enum(['free_item', 'percent_off', 'amount_off']),
  value: z.number().int().nonnegative(),
  stock: z.number().int().nonnegative().nullable().optional(),
});

export const GameTypeSchema = z.enum(['trivia', 'connect4', 'tictactoe', 'memory']);
export type GameType = z.infer<typeof GameTypeSchema>;
export const GameModeSchema = z.enum(['solo', 'table', 'cross_table']);
export type GameMode = z.infer<typeof GameModeSchema>;

export const GuestGameCreateSchema = z.object({
  gameType: GameTypeSchema,
  mode: GameModeSchema.default('solo'),
});

export const GuestGameMoveSchema = z.object({
  move: z.record(z.string(), z.unknown()),
});

export const GameFinishReasonSchema = z.enum(['normal', 'forfeit', 'abandoned']);
export type GameFinishReasonType = z.infer<typeof GameFinishReasonSchema>;

export const GameRoomViewSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  gameType: GameTypeSchema,
  status: z.string(),
  finishReason: GameFinishReasonSchema.nullable().optional(),
  disconnectDeadlineAt: z.iso.datetime({ offset: true }).nullable().optional(),
  validMoveCount: z.number().int().nonnegative().optional(),
  mode: GameModeSchema,
  seed: z.number().int(),
  players: z.array(
    z.object({
      participantId: UuidSchema,
      tableId: UuidSchema,
      score: z.number().int(),
      result: z.string().nullable(),
      disconnectedAt: z.iso.datetime({ offset: true }).nullable().optional(),
      disconnectDeadlineAt: z.iso.datetime({ offset: true }).nullable().optional(),
    }),
  ),
  state: z.record(z.string(), z.unknown()),
  pointsAwarded: z.number().int().nonnegative().optional(),
});
export type GameRoomView = z.infer<typeof GameRoomViewSchema>;

export const LeaderboardEntrySchema = z.object({
  id: UuidSchema,
  gameType: z.string(),
  period: z.string(),
  participantLabel: z.string(),
  score: z.number().int(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;
